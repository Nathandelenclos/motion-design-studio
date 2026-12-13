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
	readPaidCall,
	readUsage,
	type Spending,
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

type VoiceScope = Readonly<{
	project: string;
	configuration?: string;
	signal?: AbortSignal;
	entryPoint?: "cli" | "mcp" | "studio" | "agent-bridge" | "assistant";
	confirm?: (message: string) => Promise<boolean>;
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
type Job = Work & { scenes: ScenePlan[]; cached?: NarrationClip };

function reusableClip(clip: NarrationClip | undefined, key: GenerationKey, estimate: Cost) {
	return clip?.generationKey === key && clip.usage.cost <= estimate ? clip : undefined;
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
		const scenes = await this.readScenes(videoSlug, scope);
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
			if (!this.synth) {
				if (currentNarration(target.clip, scene.narration))
					return { scene, ref, target };
				throw new NarrationError(
					"provider-failed",
					"No narration provider is configured.",
				);
			}
			const request: NarrationRequest = {
				...this.synth.voice,
				narration: scene.narration,
				format: "wav",
				take: 1,
			};
			const key = narrationKey(this.synth, request);
			const estimate = cost(this.synth.estimate(request));
			if (reusableClip(target.clip, key, estimate))
				return { scene, ref, target };
			return { scene, ref, target, work: { request, key, estimate } };
		});
		const cached = new Map<GenerationKey, NarrationClip>();
		const jobs = new Map<GenerationKey, Job>();
		for (const item of plan) {
			if (item.work) {
				const job = jobs.get(item.work.key);
				if (job) job.scenes.push(item);
				else jobs.set(item.work.key, { ...item.work, scenes: [item] });
			} else if (item.target?.clip) {
				cached.set(item.target.clip.generationKey, item.target.clip);
			}
		}
		const batch = [...jobs.values()].map((job) => ({
			...job,
			cached: reusableClip(cached.get(job.key), job.key, job.estimate),
		}));
		const estimate = cost(
			batch.reduce((sum, job) => sum + (job.cached ? 0 : job.estimate), 0),
		);
		return { plan, batch, estimate };
	}

	async execute(input: VoiceInput, scope: VoiceScope) {
		const { plan, batch, estimate } = await this.prepare(
			input.videoSlug,
			scope,
			input.sceneId,
		);
		if (input.estimateOnly) return { estimate };
		const completed = new Map<string, NarrationClip>();
		for (const { scene, target, work } of plan) {
			if (!work && target?.clip) completed.set(scene.id, target.clip);
		}
		if (scope.signal?.aborted) throw providerError("cancelled");

		if (batch.length > 0) {
			const entryPoint = scope.entryPoint ?? "cli";
			const confirm =
				entryPoint === "cli" || entryPoint === "studio"
					? scope.confirm
					: undefined;
			const needsPayment = batch.some((job) => !job.cached);
			const ceiling =
				input.maxCost === undefined ? undefined : cost(input.maxCost);
			if (ceiling !== undefined && estimate > ceiling) {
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
		} else if (completed.size > 0) {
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
	) {
		const synth = this.synth;
		if (!synth) throw new Error("Missing speech synthesizer.");
		const calls = jobs.filter((job) => !job.cached);
		const permits = calls.length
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
					{ kind: scope.confirm ? "confirmed" : "unattended", maxCost },
					scope.signal,
				)
			: [];
		const pending = new Map(
			permits.map((permit) => [permit.generationKey, permit]),
		);

		try {
			for (const job of jobs) {
				let source = job.cached;
				const targets: { ref: NarrationScene; revision: string | null }[] = [];
				for (const { scene, ref, target } of job.scenes) {
					const current = this.clips.read(ref);
					const cached = reusableClip(current.clip, job.key, job.estimate);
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
				if (permit && !source) {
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
						completed.set(
							ref.sceneId,
							await this.clips.publish(
								{ ...record, scene: ref },
								source,
								revision,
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
					);
				}
			}
		} finally {
			for (const permit of pending.values())
				await spending.release.execute(permit.callId);
		}
	}

	private async synthesize(
		synth: SpeechSynthesizer,
		spending: Spending,
		permit: Permit,
		{ request, key, estimate }: Work,
		targets: readonly { ref: NarrationScene; revision: string | null }[],
		completed: Map<string, NarrationClip>,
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
			await spending.settle.execute(
				permit.callId,
				result.kind,
				{ beforeGeneration: result.kind !== "uncertain" },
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
			await spending.settle.execute(permit.callId, "uncertain");
			throw providerError("uncertain");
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
