import { CommandError } from "../../../catalog/command.js";
import type { Permit, ProviderFailureKind } from "../../../providers/index.js";
import {
	type CheckScriptUseCase,
	type Scene,
	ScriptError,
	sceneDurationSeconds,
} from "../../../script/index.js";
import { type Cost, cost, type ProviderId } from "../../../shared/index.js";
import {
	readPaidCall,
	readUsage,
	type Spending,
} from "../../../spending/index.js";
import type {
	NarrationClip,
	NarrationClips,
} from "../ports/narration-clips.js";
import {
	narrationKey,
	type NarrationRequest,
	type SpeechSynthesizer,
	type Synthesis,
} from "../ports/speech-synthesizer.js";
import { wavDurationSeconds } from "../../domain/wav-duration.js";

type VoiceScope = Readonly<{
	project: string;
	configuration?: string;
	signal?: AbortSignal;
	entryPoint?: "cli" | "mcp" | "studio" | "agent-bridge" | "assistant";
	confirm?: (message: string) => Promise<boolean>;
}>;

type VoiceInput = Readonly<{
	videoSlug: string;
	estimateOnly?: boolean;
	maxCost?: number;
}>;
type ScenePlan = Readonly<{
	scene: Scene;
	target: ReturnType<NarrationClips["read"]>;
	work?: Readonly<{
		request: NarrationRequest;
		key: ReturnType<typeof narrationKey>;
		estimate: Cost;
	}>;
}>;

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
): CommandError {
	const code =
		kind === "uncertain"
			? "provider-outcome-uncertain"
			: kind === "cancelled"
				? "cancelled"
				: "provider-failed";
	const message =
		kind === "missing-key" && provider === "openai"
			? "Set OPENAI_API_KEY to generate OpenAI narration."
			: failureMessages[kind];
	return new CommandError(code, message);
}

export class GenerateNarrationUseCase {
	constructor(
		private readonly script: Pick<CheckScriptUseCase, "execute">,
		private readonly clips: NarrationClips,
		private readonly synth: SpeechSynthesizer | undefined,
		private readonly openSpending: () => Spending,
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
				throw new CommandError(
					error.code,
					"Could not validate the video's script. Run the script command for details.",
				);
			}
			throw error;
		}
	}

	async prepare(videoSlug: string, scope: VoiceScope) {
		const scenes = await this.readScenes(videoSlug, scope);
		const plan = scenes.map((scene): ScenePlan => {
			const sceneRef = { videoSlug, sceneId: scene.id };
			if (!scene.narration.trim()) {
				return {
					scene,
					target: { revision: null, path: "", metadataPath: "" },
				};
			}
			const target = this.clips.read(sceneRef);
			if (!this.synth) {
				if (target.clip?.request.narration === scene.narration)
					return { scene, target };
				throw new CommandError(
					"provider-failed",
					"No narration provider is configured.",
				);
			}
			const request: NarrationRequest = {
				...this.synth.voice,
				...sceneRef,
				narration: scene.narration,
				format: "wav",
				take: 1,
			};
			const key = narrationKey(this.synth, request);
			if (target.clip?.generationKey === key) return { scene, target };
			return {
				scene,
				target,
				work: { request, key, estimate: cost(this.synth.estimate(request)) },
			};
		});
		const estimate = cost(
			plan.reduce((total, { work }) => total + (work?.estimate ?? 0), 0),
		);
		return { plan, estimate };
	}

	async execute(input: VoiceInput, scope: VoiceScope) {
		const { plan, estimate } = await this.prepare(input.videoSlug, scope);
		if (input.estimateOnly) return { estimate };
		const misses = plan.filter((item) => item.work !== undefined);
		const completed = new Map<string, NarrationClip>();
		for (const { scene, target, work } of plan) {
			if (!work && target.clip) completed.set(scene.id, target.clip);
		}
		if (scope.signal?.aborted) throw providerError("cancelled");

		if (misses.length > 0) {
			const entryPoint = scope.entryPoint ?? "cli";
			const confirm =
				entryPoint === "cli" || entryPoint === "studio"
					? scope.confirm
					: undefined;
			const ceiling =
				input.maxCost === undefined ? undefined : cost(input.maxCost);
			if (ceiling !== undefined && estimate > ceiling) {
				throw new CommandError(
					"confirmation-required",
					"The narration estimate exceeds --max-cost.",
				);
			}
			const replacements = misses.flatMap(({ target }) =>
				target.revision === null
					? []
					: [
							`${target.path}, ${target.metadataPath} (revision ${target.revision})`,
						],
			);
			if (replacements.length && (!confirm || entryPoint !== "cli")) {
				throw new CommandError(
					"confirmation-required",
					"Replacing paid narration requires confirmation in a terminal.",
				);
			}
			if (confirm) {
				const quoted = `Generate ${misses.length} narration clip(s) for up to ${estimate} USD micros?`;
				const message = replacements.length
					? `${quoted} Replace ${replacements.join(", ")}?`
					: quoted;
				if (!(await confirm(message))) {
					throw new CommandError(
						"confirmation-required",
						"Narration generation was declined.",
					);
				}
			} else if (ceiling === undefined) {
				throw new CommandError(
					"confirmation-required",
					"Set --max-cost for unattended narration.",
				);
			}
			const refreshed = await this.readScenes(input.videoSlug, scope);
			if (
				JSON.stringify(refreshed) !==
				JSON.stringify(plan.map(({ scene }) => scene))
			) {
				throw new CommandError(
					"conflict",
					"The script changed. Run voice again to review the new estimate.",
				);
			}
			if (scope.signal?.aborted) throw providerError("cancelled");
			const spending = this.openSpending();
			await spending.recover.execute();
			await this.generate(
				misses,
				spending,
				ceiling ?? estimate,
				{ ...scope, confirm },
				completed,
			);
		} else if (completed.size > 0) {
			await this.openSpending().recover.execute();
		}

		for (const clip of completed.values()) {
			if (this.clips.read(clip.request).clip?.callId !== clip.callId) {
				throw new CommandError(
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
			return clip
				? [
						{
							sceneId: scene.id,
							path: clip.path,
							durationSeconds: clip.durationSeconds,
							startSeconds: start,
						},
					]
				: [];
		});
		return { estimate, result: { clips } };
	}

	private async generate(
		plan: readonly ScenePlan[],
		spending: Spending,
		maxCost: Cost,
		scope: VoiceScope,
		completed: Map<string, NarrationClip>,
	) {
		const synth = this.synth;
		if (!synth) throw new Error("Missing speech synthesizer.");
		const jobs = plan.flatMap((item) =>
			item.work ? [{ ...item, work: item.work }] : [],
		);
		const permits = await spending.reserve.execute(
			jobs.map(({ work }) =>
				readPaidCall({
					provider: synth.provider,
					generationKey: work.key,
					estimate: work.estimate,
					command: "voice",
					port: "speech-synthesizer",
					entryPoint: scope.entryPoint ?? "cli",
					video: work.request.videoSlug,
				}),
			),
			{ kind: scope.confirm ? "confirmed" : "unattended", maxCost },
			scope.signal,
		);
		let next = 0;
		try {
			while (next < jobs.length) {
				const job = jobs[next];
				const permit = permits[next];
				const current = this.clips.read(job.work.request);
				if (current.clip?.generationKey === job.work.key) {
					completed.set(job.scene.id, current.clip);
					await spending.release.execute(permit.callId);
					next++;
					continue;
				}
				if (current.revision !== job.target.revision) {
					throw new CommandError(
						"conflict",
						"A narration artifact changed. Run voice again to review the new targets.",
					);
				}
				if (permit.signal.aborted) throw providerError("cancelled");
				next++;
				const clip = await this.synthesize(
					synth,
					spending,
					permit,
					job.work,
					current.revision,
				);
				completed.set(job.scene.id, clip);
			}
		} finally {
			for (const permit of permits.slice(next))
				await spending.release.execute(permit.callId);
		}
	}

	private async synthesize(
		synth: SpeechSynthesizer,
		spending: Spending,
		permit: Permit,
		{ request, key, estimate }: NonNullable<ScenePlan["work"]>,
		revision: string | null,
	): Promise<NarrationClip> {
		let started = false;
		let result: Synthesis;
		try {
			result = await synth.synthesize(
				request,
				Object.freeze({
					...permit,
					async consume() {
						await permit.consume();
						started = true;
					},
				}),
			);
		} catch {
			result = { kind: started ? "uncertain" : "refused-request" };
		}
		if (
			!started ||
			(result.kind !== "succeeded" && result.kind !== "incomplete")
		) {
			const kind =
				result.kind === "succeeded" || result.kind === "incomplete"
					? "refused-request"
					: result.kind;
			if (started) await spending.settle.execute(permit.callId, kind);
			else await spending.release.execute(permit.callId);
			throw providerError(kind, synth.provider);
		}

		let usage: ReturnType<typeof readUsage>;
		let actualCost: Cost;
		try {
			usage = readUsage(result.usage.units);
			actualCost = cost(result.usage.cost);
			if (Object.keys(usage).length === 0 || actualCost > estimate)
				throw new Error("Invalid reported usage.");
		} catch {
			await spending.settle.execute(permit.callId, "uncertain");
			throw providerError("uncertain");
		}

		if (result.kind === "incomplete") {
			await spending.settle.execute(
				permit.callId,
				"incomplete",
				usage,
				actualCost,
			);
			throw new CommandError(
				"provider-failed",
				"The provider charged for narration without returning a complete clip.",
			);
		}
		try {
			wavDurationSeconds(result.audio);
		} catch {
			await spending.settle.execute(
				permit.callId,
				"incomplete",
				usage,
				actualCost,
			);
			throw new CommandError(
				"provider-failed",
				"The provider charged for narration but returned invalid audio.",
			);
		}
		let clip: NarrationClip;
		try {
			clip = await this.clips.publish(
				{
					callId: permit.callId,
					provider: synth.provider,
					request,
					generationKey: key,
					usage: { units: usage, cost: actualCost },
				},
				result.audio,
				revision,
			);
		} catch (error) {
			await spending.settle.execute(
				permit.callId,
				"succeeded",
				usage,
				actualCost,
			);
			if (error instanceof CommandError) throw error;
			throw new CommandError(
				"check-failed",
				"The provider charged for narration but the clip could not be published.",
			);
		}
		await spending.settle.execute(
			permit.callId,
			"succeeded",
			usage,
			actualCost,
		);
		return clip;
	}
}
