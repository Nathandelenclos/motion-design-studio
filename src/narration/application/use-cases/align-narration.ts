import { type Permit, type ProviderFailureKind, trackPermitConsumption } from "../../../providers/index.js";
import type { CheckScriptUseCase } from "../../../script/index.js";
import { cost, providerKeyEnvironment, type GenerationKey } from "../../../shared/index.js";
import { BilledGenerationError, readPaidCall, readUsage, type Spending } from "../../../spending/index.js";
import { estimateWordTimings } from "../../domain/caption.js";
import { alignWordTimings } from "../../domain/align-word-timings.js";
import type { WordTiming } from "../../domain/word-timing.js";
import { hasNarration } from "../../domain/current-narration.js";
import { NarrationError } from "../narration-error.js";
import type { AlignmentCache, AlignmentSource, SceneAlignment } from "../ports/alignment-cache.js";
import { alignmentKey, type WordAligner } from "../ports/word-aligner.js";

type AlignmentInput = Readonly<{
	videoSlug: string;
	sceneId?: string;
	estimateOnly?: boolean;
	maxCost?: number;
	rebill?: boolean;
}>;
type AlignmentScope = Readonly<{
	project: string;
	configuration?: string;
	signal?: AbortSignal;
	confirm?: (message: string) => Promise<boolean>;
}>;

function projectAlignment(source: AlignmentSource, sceneId: string, words: readonly WordTiming[]): SceneAlignment {
	const narration = source.request.narration;
	const aligned = alignWordTimings(narration, source.durationSeconds, words);
	return {
		sceneId, narration,
		wordTimings: aligned ?? estimateWordTimings(narration, source.durationSeconds),
		usedFallback: aligned === undefined,
	};
}

function alignmentFailure(kind: ProviderFailureKind, local: boolean) {
	if (kind === "uncertain")
		return new NarrationError("provider-outcome-uncertain", "Transcription billing is uncertain. Check costs before retrying.");
	if (kind === "cancelled") return new NarrationError("cancelled", "Word alignment was cancelled.");
	return new NarrationError("provider-failed", local
		? "Local alignment failed. Run voice-align-install to verify the Whisper installation."
		: kind === "missing-key" ? `Set ${providerKeyEnvironment.openai} to align narration with OpenAI.`
			: `OpenAI alignment failed (${kind}).`);
}

export class AlignNarrationUseCase {
	constructor(
		private readonly script: Pick<CheckScriptUseCase, "execute">,
		private readonly cache: AlignmentCache,
		private readonly aligner: WordAligner,
		private readonly openSpending: () => Spending,
	) {}

	async prepare({ videoSlug, sceneId }: AlignmentInput, scope: Pick<AlignmentScope, "project">) {
		const { scenes } = await this.script.execute({ projectRoot: scope.project, videoSlug });
		const selected = sceneId ? scenes.filter(({ id }) => id === sceneId) : scenes;
		if (!selected.length && sceneId)
			throw new NarrationError("not-found", "The requested narration scene does not exist.");
		const sources = selected.flatMap(({ id, narration }) => {
			if (!hasNarration(narration)) return [];
			const source = this.cache.readSource({ videoSlug, sceneId: id }, narration);
			if (!source && sceneId)
				throw new NarrationError("not-found", "The scene has no current PCM WAV narration clip.");
			return source ? [{ sceneId: id, source }] : [];
		});
		const missing = new Map(
			sources.filter(({ source }) => !source.wordTimings.length && !this.reusableAlignment(videoSlug, source))
				.map((entry) => [entry.source.digest, entry] as const),
		);
		const plan = Array.from(missing.values(), ({ sceneId, source }) => ({
			sceneId, source, key: alignmentKey(this.aligner, source.digest), estimate: this.aligner.estimate(source),
		}));
		const estimate = cost(plan.reduce((total, item) => total + item.estimate, 0));
		return { scenes, sources, plan, estimate };
	}

	async execute(input: AlignmentInput, scope: AlignmentScope) {
		const { videoSlug, estimateOnly, maxCost, rebill } = input;
		const { scenes, sources, plan, estimate } = await this.prepare(input, scope);
		if (estimateOnly) return { estimate };
		const local = this.aligner.provider === "whisper-cpp";
		if (scope.signal?.aborted) throw alignmentFailure("cancelled", local);
		if (!local && plan.length && (maxCost === undefined || maxCost < estimate)) {
			throw new NarrationError("confirmation-required", "Set --max-cost to cover the alignment estimate.");
		}
		if (!local && plan.length) {
			if (rebill && !scope.confirm)
				throw new NarrationError("confirmation-required", "Rebilling requires confirmation in an interactive terminal.");
			const quote = rebill
				? `Allow OpenAI to bill again for missing alignment, up to ${estimate} USD micros?`
				: `Align narration with OpenAI for up to ${estimate} USD micros?`;
			if (scope.confirm && !(await scope.confirm(quote)))
				throw new NarrationError("confirmation-required", "Word alignment was declined.");
		}
		if (plan.length) {
			const refreshed = await this.script.execute({ projectRoot: scope.project, videoSlug });
			if (JSON.stringify(refreshed.scenes) !== JSON.stringify(scenes) ||
				sources.some(({ sceneId, source }) =>
					this.cache.readSource({ videoSlug, sceneId }, source.request.narration)?.digest !== source.digest,
				))
				throw new NarrationError("conflict", "The narration changed after the quote. Run voice-align again.");
			const spending = this.openSpending();
			const pending = new Map<GenerationKey, Permit>();
			if (!local) {
				await spending.recover.execute();
				const permits = await spending.reserve.execute(plan.map(({ key, estimate }) => readPaidCall({
					provider: "openai", generationKey: key, estimate, command: "voice-align",
					port: "word-aligner", entryPoint: "cli", video: videoSlug,
				})), { kind: scope.confirm ? "confirmed" : "unattended", maxCost: cost(maxCost ?? 0) },
				scope.signal, !rebill).catch((error: unknown) => {
					if (!(error instanceof BilledGenerationError)) throw error;
					throw new NarrationError("conflict", "OpenAI already billed this audio, but its alignment is missing. To allow another charge, rerun with --openai --rebill and --max-cost in an interactive terminal.");
				});
				for (const permit of permits) pending.set(permit.generationKey, permit);
			}
			try {
				for (const { sceneId, source, key, estimate: quote } of plan) {
					if (scope.signal?.aborted) throw alignmentFailure("cancelled", local);
					if (this.reusableAlignment(videoSlug, source)) continue;
					const audio = this.cache.readAudio({ videoSlug, sceneId }, source.digest);
					if (!audio) throw new NarrationError("conflict", "A narration clip changed. Run voice-align again.");
					const permit = local ? spending.localAlignment.execute(key, scope.signal) : pending.get(key);
					if (!permit) throw new NarrationError("internal", "Missing alignment permit.");
					pending.delete(key);
					const targets = sources.filter((entry) => entry.source.digest === source.digest && !entry.source.wordTimings.length);
					await this.align(videoSlug, source.digest, audio, targets, permit, quote, local, spending);
				}
			} finally {
				for (const { callId } of pending.values()) await spending.release.execute(callId);
			}
		} else if (sources.some(({ source }) => !source.wordTimings.length && this.cache.findReusableAlignment(videoSlug, source.digest)?.usage)) {
			await this.openSpending().recover.execute();
		}

		if (plan.length) {
			const refreshed = await this.script.execute({ projectRoot: scope.project, videoSlug });
			if (JSON.stringify(refreshed.scenes) !== JSON.stringify(scenes))
				throw new NarrationError("conflict", "The script changed during alignment. Run voice-align to reuse the saved transcript.");
		}
		const clips = [];
		const receipts = new Map<GenerationKey, NonNullable<ReturnType<AlignmentCache["findReusableAlignment"]>>>();
		for (const { sceneId, source } of sources) {
			const current = this.cache.readSource({ videoSlug, sceneId }, source.request.narration);
			if (current?.digest !== source.digest)
				throw new NarrationError("conflict", "A narration clip changed. Run voice-align again.");
			if (current.wordTimings.length) {
				clips.push({ sceneId, path: source.path, wordTimings: current.wordTimings, usedFallback: false });
				continue;
			}
			const receipt = receipts.get(source.digest) ?? this.cache.findReusableAlignment(videoSlug, source.digest);
			const projected = projectAlignment(source, sceneId, receipt?.words ?? []);
			const { wordTimings, usedFallback } = projected;
			if (receipt) {
				const scenes = receipts.has(source.digest) ? receipt.scenes : [];
				receipts.set(source.digest, { ...receipt, scenes: [...scenes, projected] });
			}
			clips.push({ sceneId, path: source.path, wordTimings, usedFallback });
		}
		for (const [digest, receipt] of receipts) await this.cache.publishAlignment(videoSlug, digest, receipt);
		return { estimate, result: { clips } };
	}

	private reusableAlignment(videoSlug: string, source: AlignmentSource) {
		const receipt = this.cache.findReusableAlignment(videoSlug, source.digest);
		if (!receipt || receipt.usage || this.aligner.provider === "whisper-cpp") return receipt;
		// A requested paid alignment may replace only a low-confidence local result.
		return alignWordTimings(source.request.narration, source.durationSeconds, receipt.words) ? receipt : undefined;
	}

	private async align(
		videoSlug: string, digest: GenerationKey, audio: Uint8Array,
		targets: readonly { sceneId: string; source: AlignmentSource }[],
		permit: Permit, quote: number, local: boolean, spending: Spending,
	) {
		const tracked = trackPermitConsumption(permit);
		const result = await this.aligner.align({ audio }, tracked.permit).catch(() => ({
			kind: tracked.consumed ? "uncertain" as const : "refused-request" as const,
		}));
		if (!tracked.consumed) {
			if (!local) await spending.release.execute(permit.callId);
			throw alignmentFailure(result.kind === "succeeded" ? "refused-request" : result.kind, local);
		}
		if (result.kind !== "succeeded") {
			if (!local) {
				const usage = "usage" in result ? result.usage : undefined;
				const exceededQuote = usage !== undefined && usage.cost > quote;
				await spending.settle.execute(permit.callId, exceededQuote ? "refused-request" : usage ? "incomplete" : result.kind, usage
					? { usage: readUsage(usage.units), actualCost: usage.cost }
					: { beforeGeneration: result.kind !== "uncertain" });
				if (usage) {
					const reason = exceededQuote
						? "OpenAI charged more than the estimate and did not return valid word timings. Check costs."
						: "OpenAI billed this audio but did not return valid word timings.";
					throw new NarrationError("provider-failed", `${reason} To allow another charge, rerun with --openai --rebill and --max-cost in an interactive terminal.`);
				}
			}
			throw alignmentFailure(result.kind, local);
		}
		const { words, usage } = result;
		if (!local && !usage) {
			await spending.settle.execute(permit.callId, "uncertain");
			throw alignmentFailure("uncertain", local);
		}
		let outcome: "refused-request" | "incomplete" | "succeeded" = "incomplete";
		try {
			if (usage && usage.cost > quote) {
				outcome = "refused-request";
				throw alignmentFailure("refused-request", local);
			}
			await this.cache.publishAlignment(videoSlug, digest, {
				key: permit.generationKey, callId: permit.callId, words, usage,
				scenes: targets.map(({ sceneId, source }) => projectAlignment(source, sceneId, words)),
			});
			outcome = "succeeded";
		} finally {
			if (!local && usage) await spending.settle.execute(permit.callId, outcome, {
				usage: readUsage(usage.units), actualCost: usage.cost,
			});
		}
	}
}
