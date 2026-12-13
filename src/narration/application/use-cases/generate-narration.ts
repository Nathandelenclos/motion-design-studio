import { type Permit, type ProviderFailureKind, trackPermitConsumption } from "../../../providers/index.js";
import {
	type CheckScriptUseCase,
	type Scene,
	ScriptError,
	sceneDurationSeconds,
} from "../../../script/index.js";
import {
	type Cost,
	cost,
	type GenerationKey,
	type ProviderId,
} from "../../../shared/index.js";
import {
	ceilingCoversEstimate,
	readPaidCall,
	readUsage,
	type Spending,
	SpendingError,
} from "../../../spending/index.js";
import { NarrationError } from "../narration-error.js";
import { providerKeyEnvironment, wavDurationSeconds } from "../../../shared/index.js";
import type {
	NarrationClip,
	NarrationClips,
	NarrationScene,
} from "../ports/narration-clips.js";
import {
	narrationKey,
	type NarrationRequest,
	type SpeechSynthesizer,
	type Synthesis,
} from "../ports/speech-synthesizer.js";
import { currentNarration, hasNarration } from "../../domain/current-narration.js";

type StudioQuote = Readonly<{
	operation: "generate-narration";
	provider: ProviderId | null;
	scenes: readonly string[];
	replacements: readonly { path: string; metadataPath: string }[];
	estimate: Cost;
	maxCost: number | null;
	remainingBudget: Cost | null;
	canExecute: boolean;
}>;

type VoiceScope = Readonly<{
	project: string;
	configuration?: string;
	signal?: AbortSignal;
	entryPoint?: "cli" | "mcp" | "studio" | "agent-bridge" | "assistant";
	confirm?: (message: string) => Promise<boolean>;
	studio?: {
		verifyRevision(binding: string): void;
		approve(quote: StudioQuote, required: boolean): Promise<void>;
	};
}>;

type VoiceInput = Readonly<{
	videoSlug: string;
	sceneId?: string;
	estimateOnly?: boolean;
	maxCost?: number;
}>;
type Work = Readonly<{
	request: NarrationRequest;
	key: GenerationKey;
	estimate: Cost;
}>;
type Target = ReturnType<NarrationClips["read"]>;
type ScenePlan = Readonly<{
	scene: Scene;
	ref: NarrationScene;
	target?: Target;
	work?: Work;
}>;
type Job = Work & { scenes: ScenePlan[]; cached?: NarrationClip; cacheRevision?: string | null };

function reusableClip(clip: NarrationClip | undefined, key: GenerationKey, estimate: Cost) {
	return clip?.generationKey === key && clip.usage.cost <= estimate ? clip : undefined;
}

function readEstimate(read: () => number, studio: boolean) {
	try {
		return cost(read());
	} catch (cause) {
		if (!studio) throw cause;
		throw new NarrationError("check-failed", "The narration estimate is unavailable.", { cause });
	}
}

const failureMessages: Record<ProviderFailureKind, string> = {
	"missing-key": "The narration provider credential is missing.",
	"key-rejected": "The narration provider rejected its credential.",
	"rate-limited": "The narration provider is rate limiting requests.",
	"quota-exhausted": "The narration provider quota is exhausted.",
	"refused-request": "The narration provider refused the request.",
	cancelled: "Narration generation was cancelled.",
	unreachable: "The narration provider could not be reached.",
	uncertain:
		"Narration billing is uncertain. Check costs and reconcile the call before retrying.",
};

function providerError(
	kind: ProviderFailureKind,
	provider?: ProviderId,
): NarrationError {
	const code =
		kind === "uncertain"
			? "provider-outcome-uncertain"
			: kind === "cancelled"
				? "cancelled"
				: "provider-failed";
	let message = failureMessages[kind];
	if (kind === "missing-key") {
		if (provider === "openai") message = `Set ${providerKeyEnvironment.openai} to generate OpenAI narration.`;
		if (provider === "elevenlabs") message = `Set ${providerKeyEnvironment.elevenlabs} to generate ElevenLabs narration.`;
	}
	return new NarrationError(code, message);
}

async function keepUncertainReservation(spending: Spending, callId: string): Promise<never> {
	const error = providerError("uncertain");
	try {
		await spending.settle.execute(callId, "uncertain");
	} catch (cause) {
		error.cause = cause;
		void spending.settle.retryUncertain(callId);
	}
	throw error;
}

async function rejectOverruns(
	spending: Spending,
	jobs: readonly Job[],
	clips: Iterable<NarrationClip>,
) {
	const keys = new Set(jobs.map((job) => job.key));
	for (const clip of clips) keys.add(clip.generationKey);
	const overruns = await spending.recover.execute();
	if (overruns.some((key) => keys.has(key))) throw providerError("refused-request");
}

export class GenerateNarrationUseCase {
	constructor(
		private readonly script: Pick<CheckScriptUseCase, "execute">,
		private readonly clips: NarrationClips,
		private readonly synth: SpeechSynthesizer | undefined,
		private readonly openSpending: () => Spending,
		private readonly readStudioScript: (projectRoot: string, videoSlug: string) => Promise<{
			scenes: readonly Scene[];
			revision: string;
		}>,
	) {}

	private async readScenes(
		videoSlug: string,
		scope: VoiceScope,
	): Promise<readonly Scene[]> {
		try {
			return (
				await this.script.execute({ projectRoot: scope.project, videoSlug })
			).scenes;
		} catch (error) {
			if (error instanceof ScriptError) {
				throw new NarrationError(
					error.code,
					"Could not validate the video's script. Run the script command for details.",
				);
			}
			throw error;
		}
	}

	async prepare(videoSlug: string, scope: VoiceScope, sceneId?: string) {
		const synth = this.synth;
		const { scenes, revision } = scope.studio
			? await this.readStudioScript(scope.project, videoSlug)
			: { scenes: await this.readScenes(videoSlug, scope), revision: undefined };
		if (sceneId && !scenes.some(({ id }) => id === sceneId))
			throw new NarrationError("not-found", "The requested narration scene does not exist.");
		const plan = scenes.map((scene): ScenePlan => {
			const ref = { videoSlug, sceneId: scene.id };
			if (!hasNarration(scene.narration)) return { scene, ref };
			const target = this.clips.read(ref);
			if (sceneId && scene.id !== sceneId)
				return currentNarration(target.clip, scene.narration)
					? { scene, ref, target }
					: { scene, ref };
			if (!synth) {
				if (currentNarration(target.clip, scene.narration))
					return { scene, ref, target };
				throw new NarrationError(
					"provider-failed",
					"No narration provider is configured.",
				);
			}
			const request: NarrationRequest = {
				...synth.voice,
				narration: scene.narration,
				format: "wav",
				take: 1,
			};
			const key = narrationKey(synth, request);
			const estimate = readEstimate(() => synth.estimate(request), Boolean(scope.studio));
			if (reusableClip(target.clip, key, estimate))
				return { scene, ref, target };
			return { scene, ref, target, work: { request, key, estimate } };
		});
		const cached = new Map<GenerationKey, Target>();
		const jobs = new Map<GenerationKey, Job>();
		for (const item of plan) {
			if (item.work) {
				const job = jobs.get(item.work.key);
				if (job) job.scenes.push(item);
				else jobs.set(item.work.key, { ...item.work, scenes: [item] });
			} else if (item.target?.clip) {
				cached.set(item.target.clip.generationKey, item.target);
			}
		}
		const batch = [...jobs.values()].map((job) => {
			const source = cached.get(job.key);
			return {
				...job,
				cached: reusableClip(source?.clip, job.key, job.estimate),
				cacheRevision: source?.revision,
			};
		});
		const estimate = readEstimate(
			() => batch.reduce((sum, job) => sum + (job.cached ? 0 : job.estimate), 0),
			Boolean(scope.studio),
		);
		return { plan, batch, estimate, revision };
	}

	private binding(input: VoiceInput, scope: VoiceScope, prepared: Awaited<ReturnType<GenerateNarrationUseCase["prepare"]>>) {
		return JSON.stringify([
			scope.project, "voice", input, this.synth?.provider, this.synth?.voice,
			prepared.revision, prepared.estimate,
			prepared.plan.map(({ scene, target, work }) => [
				scene.id, target?.path, target?.metadataPath, target?.revision, work?.key ?? target?.clip?.generationKey,
			]),
			prepared.batch.map(({ key, estimate, cached, cacheRevision }) => [key, estimate, cached?.path, cacheRevision]),
		]);
	}

	async execute(input: VoiceInput, scope: VoiceScope) {
		if (scope.entryPoint === "studio" && !scope.studio)
			throw new NarrationError("confirmation-required", "Use the Studio narration confirmation.");
		const prepared = await this.prepare(
			input.videoSlug,
			scope,
			input.sceneId,
		);
		const { plan, batch, estimate } = prepared;
		let checkPlan: (() => Promise<boolean>) | undefined;
		if (scope.studio) {
			const needsPayment = batch.some((job) => !job.cached);
			const budget = this.openSpending().budget.quote(estimate, needsPayment);
			const replacements = plan.flatMap(({ target, work }) => target && target.revision !== null && work
				? [{ path: target.path, metadataPath: target.metadataPath }] : []);
			const quote: StudioQuote = {
				operation: "generate-narration", provider: this.synth?.provider ?? null,
				scenes: plan.filter(({ work }) => work).map(({ scene }) => scene.id),
				replacements, estimate, maxCost: input.maxCost ?? null, ...budget,
			};
			if (input.estimateOnly) return quote;
			const binding = this.binding(input, scope, prepared);
			scope.studio.verifyRevision(binding);
			const required = needsPayment || replacements.length > 0;
			const remaining = budget.remainingBudget ?? undefined;
			if (!budget.canExecute)
				throw new SpendingError("budget-exceeded", "A sufficient project budget is required.", estimate, remaining);
			if (required && !ceilingCoversEstimate(estimate, input.maxCost))
				throw new SpendingError("confirmation-required", "Provide a cost ceiling that covers the estimate.", estimate, remaining);
			await scope.studio.approve(quote, required);
			checkPlan = async () => {
				try {
					const current = await this.prepare(input.videoSlug, scope, input.sceneId);
					return this.binding(input, scope, current) === binding;
				} catch {
					return false;
				}
			};
		}
		if (input.estimateOnly) return { estimate };
		const completed = new Map<string, NarrationClip>();
		for (const { scene, target, work } of plan) {
			if (!work && target?.clip) completed.set(scene.id, target.clip);
		}
		if (scope.signal?.aborted) throw providerError("cancelled");

		if (batch.length > 0 && !scope.studio) {
			const entryPoint = scope.entryPoint ?? "cli";
			const confirm = entryPoint === "cli" ? scope.confirm : undefined;
			const needsPayment = batch.some((job) => !job.cached);
			const ceiling =
				input.maxCost === undefined ? undefined : cost(input.maxCost);
			if (ceiling !== undefined && !ceilingCoversEstimate(estimate, ceiling)) {
				throw new NarrationError(
					"confirmation-required",
					"The narration estimate exceeds --max-cost.",
				);
			}
			const replacements = plan.flatMap(({ target, work }) =>
				target?.revision && work
					? [
							`${target.path}, ${target.metadataPath} (revision ${target.revision})`,
						]
					: [],
			);
			if (replacements.length && (!confirm || entryPoint !== "cli")) {
				throw new NarrationError(
					"confirmation-required",
					"Replacing paid narration requires confirmation in a terminal.",
				);
			}
			if (confirm && (needsPayment || replacements.length)) {
				const quote = `Generate narration for up to ${estimate} USD micros?`;
				const message = replacements.length
					? `${quote} Replace ${replacements.join(", ")}?`
					: quote;
				if (!(await confirm(message)))
					throw new NarrationError(
						"confirmation-required",
						"Narration generation was declined.",
					);
			} else if (needsPayment && ceiling === undefined) {
				throw new NarrationError(
					"confirmation-required",
					"Set --max-cost for unattended narration.",
				);
			}
			const refreshed = await this.readScenes(input.videoSlug, scope);
			if (
				JSON.stringify(refreshed) !==
				JSON.stringify(plan.map(({ scene }) => scene))
			) {
				throw new NarrationError(
					"conflict",
					"The script changed. Run voice again to review the new estimate.",
				);
			}
			if (scope.signal?.aborted) throw providerError("cancelled");
			const spending = this.openSpending();
			await rejectOverruns(spending, batch, completed.values());
			await this.generate(
				batch,
				input.videoSlug,
				plan,
				spending,
				ceiling ?? estimate,
				{ ...scope, confirm },
				completed,
			);
		} else if (scope.studio && batch.length > 0) {
			await this.generate(batch, input.videoSlug, plan, this.openSpending(), cost(input.maxCost ?? 0), scope, completed, checkPlan);
		} else if (!scope.studio && completed.size > 0) {
			await rejectOverruns(this.openSpending(), [], completed.values());
		}

		for (const clip of completed.values()) {
			const observed = this.clips.read(clip.scene).clip;
			if (
				observed?.callId !== clip.callId ||
				observed.generationKey !== clip.generationKey
			) {
				throw new NarrationError(
					"conflict",
					"A narration artifact changed. Run voice again to check the clips.",
				);
			}
		}
		let startSeconds = 0;
		const clips = plan.flatMap(({ scene }) => {
			const clip = completed.get(scene.id);
			const start = startSeconds;
			startSeconds += sceneDurationSeconds(scene, clip?.durationSeconds);
			return clip && (!input.sceneId || input.sceneId === scene.id)
				? [
						{
							sceneId: scene.id,
							path: clip.path,
							durationSeconds: clip.durationSeconds,
							startSeconds: start,
							...(clip.timingWarning ? { timingWarning: clip.timingWarning } : {}),
						},
					]
				: [];
		});
		return { estimate, result: { clips } };
	}

	private async generate(
		jobs: readonly Job[],
		videoSlug: string,
		plan: readonly ScenePlan[],
		spending: Spending,
		maxCost: Cost,
		scope: VoiceScope,
		completed: Map<string, NarrationClip>,
		checkPlan?: () => Promise<boolean>,
	) {
		const synth = this.synth;
		if (!synth) throw new Error("Missing speech synthesizer.");
		const calls = jobs.filter((job) => !job.cached);
		const permits = calls.length || checkPlan
			? await spending.reserve.execute(
					calls.map(({ key, estimate }) =>
						readPaidCall({
							provider: synth.provider,
							generationKey: key,
							estimate,
							command: "voice",
							port: "speech-synthesizer",
							entryPoint: scope.entryPoint ?? "cli",
							video: videoSlug,
						}),
					),
					{ kind: scope.confirm || scope.studio ? "confirmed" : "unattended", maxCost },
					scope.signal,
					false,
					checkPlan,
				)
			: [];
		const pending = new Map(
			permits.map((permit) => [permit.generationKey, permit]),
		);

		let failure: { error: unknown } | undefined;
		try {
			for (const job of jobs) {
				let source = job.cached;
				const targets: { ref: NarrationScene; revision: string | null }[] = [];
				for (const { scene, ref, target } of job.scenes) {
					const current = this.clips.read(ref);
					const cached = !scope.studio && reusableClip(current.clip, job.key, job.estimate);
					if (cached) {
						source = cached;
						completed.set(scene.id, cached);
					} else if (current.revision !== target?.revision) {
						throw new NarrationError(
							"conflict",
							"A narration artifact changed. Run voice again to review the new targets.",
						);
					} else targets.push({ ref, revision: current.revision });
				}
				if (scope.signal?.aborted) throw providerError("cancelled");
				const permit = pending.get(job.key);
				if (permit && !source && !scope.studio) {
					// Another scene may have published this generation before we reserved it.
					for (const { scene, ref, work } of plan) {
						if (work || scene.narration !== job.request.narration) continue;
						source = reusableClip(this.clips.read(ref).clip, job.key, job.estimate);
						if (source) {
							completed.set(scene.id, source);
							break;
						}
					}
				}
				if (source) {
					if (permit) {
						await spending.release.execute(permit.callId);
						pending.delete(job.key);
					}
					const { path: _path, durationSeconds: _duration, ...record } = source;
					for (const { ref, revision } of targets) {
						if (scope.studio && scope.signal?.aborted) throw providerError("cancelled");
						completed.set(
							ref.sceneId,
							await this.clips.publish(
								{ ...record, scene: ref },
								source,
								revision,
								scope.studio ? { sourceRevision: job.cacheRevision, signal: scope.signal } : undefined,
							),
						);
					}
				} else if (permit) {
					pending.delete(job.key);
					await this.synthesize(
						synth,
						spending,
						permit,
						job,
						targets,
						completed,
						scope.studio ? scope.signal : undefined,
					);
				}
			}
		} catch (error) {
			failure = { error };
		}
		const errors: unknown[] = [];
		for (const permit of pending.values()) {
			try {
				await spending.release.execute(permit.callId);
			} catch (error) {
				errors.push(error);
			}
		}
		if (errors.length) {
			const message = "Could not release unused narration reservations.";
			const primary = failure?.error;
			if (!(primary instanceof Error)) throw new AggregateError(errors, message, { cause: primary });
			primary.cause = new AggregateError(errors, message, { cause: primary.cause });
		}
		if (failure) throw failure.error;
	}

	private async synthesize(
		synth: SpeechSynthesizer,
		spending: Spending,
		permit: Permit,
		{ request, key, estimate }: Work,
		targets: readonly { ref: NarrationScene; revision: string | null }[],
		completed: Map<string, NarrationClip>,
		signal?: AbortSignal,
	) {
		const tracked = trackPermitConsumption(permit);
		let result: Synthesis;
		try {
			result = await synth.synthesize(request, tracked.permit);
		} catch {
			result = { kind: tracked.consumed ? "uncertain" : "refused-request" };
		}

		if (!tracked.consumed) {
			await spending.release.execute(permit.callId);
			throw providerError(
				result.kind === "succeeded" ? "refused-request" : result.kind,
				synth.provider,
			);
		}
		if (!("usage" in result)) {
			if (result.kind === "uncertain") return keepUncertainReservation(spending, permit.callId);
			await spending.settle.execute(
				permit.callId,
				result.kind,
				{ beforeGeneration: true },
			);
			throw providerError(result.kind, synth.provider);
		}

		let usage: ReturnType<typeof readUsage>;
		let actualCost: Cost;
		try {
			usage = readUsage(result.usage.units);
			actualCost = cost(result.usage.cost);
			if (Object.keys(usage).length === 0)
				throw new Error("Missing reported usage.");
		} catch {
			return keepUncertainReservation(spending, permit.callId);
		}

		if (result.kind === "refused-request" || actualCost > estimate) {
			await spending.settle.execute(
				permit.callId,
				"refused-request",
				{ usage, actualCost },
			);
			throw providerError("refused-request");
		}
		try {
			wavDurationSeconds(result.audio);
		} catch {
			await spending.settle.execute(
				permit.callId,
				"refused-request",
				{ usage, actualCost },
			);
			throw new NarrationError(
				"provider-failed",
				"The provider charged for narration but returned invalid audio.",
			);
		}
		try {
			for (const { ref, revision } of targets) {
				if (signal?.aborted) throw providerError("cancelled");
				const clip = await this.clips.publish(
					{
						scene: ref,
						callId: permit.callId,
						provider: synth.provider,
						request,
						requestVersion: synth.requestVersion,
						generationKey: key,
						usage: { units: usage, cost: actualCost },
						wordTimings: result.wordTimings ?? [],
						timingWarning: result.timingWarning,
					},
					result.audio,
					revision,
					signal ? { signal } : undefined,
				);
				completed.set(ref.sceneId, clip);
			}
		} catch (error) {
			if (error instanceof NarrationError) throw error;
			throw new NarrationError(
				"check-failed",
				"The provider charged for narration but the clip could not be published.",
			);
		} finally {
			await spending.settle.execute(
				permit.callId,
				"succeeded",
				{ usage, actualCost },
			);
		}
	}
}
