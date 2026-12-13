import { createHash } from "node:crypto";
import { z } from "zod";
import { maxProjectSlugLength, projectSlugPattern, providerIds } from "../../shared/index.js";
import { CommandError } from "../../catalog/command.js";
import { NarrationError } from "../application/narration-error.js";
import { NarrationRequestError } from "../application/ports/speech-synthesizer.js";
import { ReservationPlanChangedError, SpendingError } from "../../spending/index.js";
import { ScriptError } from "../../script/index.js";
import type { AlignNarrationUseCase } from "../application/use-cases/align-narration.js";
import type { GenerateNarrationUseCase } from "../application/use-cases/generate-narration.js";

const usdMicros = z.int().nonnegative();
const inputSchema = z.strictObject({
	videoSlug: z
		.string()
		.max(maxProjectSlugLength)
		.regex(projectSlugPattern),
	estimateOnly: z.boolean().optional(),
	maxCost: usdMicros.optional(),
	elevenlabsVoice: z.string().regex(/^[A-Za-z0-9]{20}$/).optional(),
	sceneId: z.string().regex(/^[a-z0-9-]+$/).optional(),
});
const studioInputSchema = inputSchema.omit({ elevenlabsVoice: true });
const clip = z.strictObject({
	sceneId: z.string(),
	path: z.string(),
	durationSeconds: z.number().positive(),
	startSeconds: z.number().nonnegative(),
	timingWarning: z.enum(["adjusted", "unavailable"]).optional(),
});
const outputSchema = z.strictObject({
	estimate: usdMicros,
	result: z.strictObject({ clips: z.array(clip) }).optional(),
});
const narrationPath = /^videos\/[a-z0-9]+(?:-[a-z0-9]+)*\/audio\/narration-[a-z0-9-]+/;
const wavPath = z.string().regex(new RegExp(`${narrationPath.source}\\.wav$`));
const studioCosts = z.strictObject({ estimate: usdMicros, remainingBudget: usdMicros.nullable() });
const studioQuoteSchema = studioCosts.extend({
	operation: z.literal("generate-narration"),
	provider: z.enum(providerIds).nullable(),
	scenes: z.array(inputSchema.shape.sceneId.unwrap()),
	replacements: z.array(z.strictObject({
		path: wavPath,
		metadataPath: z.string().regex(new RegExp(`${narrationPath.source}\\.json$`)),
	})),
	maxCost: usdMicros.nullable(),
	needsPayment: z.boolean(),
}).transform(({ needsPayment, ...quote }) => ({
	...quote,
	canExecute: !needsPayment || (quote.remainingBudget !== null && quote.estimate <= quote.remainingBudget),
}));
const studioOutputSchema = outputSchema.extend({
	result: z.strictObject({
		clips: z.array(clip.extend({ sceneId: inputSchema.shape.sceneId.unwrap(), path: wavPath })),
	}),
});

function parseInput(input: unknown) {
	const parsed = inputSchema.safeParse(input);
	if (!parsed.success) {
		throw new CommandError(
			"invalid-input",
			"Provide a video slug and valid voice, scene and cost options.",
		);
	}
	return parsed.data;
}

function mapNarrationError(error: unknown): never {
	if (error instanceof NarrationError || error instanceof ScriptError)
		throw new CommandError(error.code, error.message, undefined, { cause: error });
	if (error instanceof NarrationRequestError)
		throw new CommandError("invalid-input", error.message);
	throw error;
}

type Scope = Parameters<GenerateNarrationUseCase["execute"]>[1];

export function voiceCommand(
	openNarration: (scope: Scope, elevenlabsVoice?: string) => GenerateNarrationUseCase,
) {
	function open(scope: Scope, elevenlabsVoice?: string) {
		try {
			return openNarration(scope, elevenlabsVoice);
		} catch (error) {
			return mapNarrationError(error);
		}
	}

	return {
		name: "voice" as const,
		description: "Generate narration clips for a video",
		effects: ["write-project-files", "paid-call"] as const,
		inputSchema,
		outputSchema,
		cli: {
			positional: "videoSlug",
			usage:
				"voice <video-slug> [--elevenlabs-voice <voice-id>] [--scene <scene-id>] [--estimate-only] [--max-cost <usd-micros>] [--json]",
			flags: {
				"estimate-only": {
					type: "boolean",
					description: "Quote missing clips without generating audio",
				},
				"max-cost": {
					type: "string",
					description: "Maximum cost in millionths of a US dollar",
				},
				"elevenlabs-voice": {
					type: "string",
					description: "Use a supported ElevenLabs Infinity voice",
				},
				scene: {
					type: "string",
					description: "Generate narration for one scene",
				},
			},
			json: true,
		} as const,
		async prepare(input: unknown, scope: Scope) {
			const { videoSlug, elevenlabsVoice, sceneId } = parseInput(input);
			const { plan, estimate } = await open(scope, elevenlabsVoice)
				.prepare(videoSlug, scope, sceneId)
				.catch(mapNarrationError);
			const overwrites = plan.flatMap(({ target, work }) =>
				work && target && target.revision !== null
					? [
							{
								path: target.path,
								metadataPath: target.metadataPath,
								revision: target.revision,
							},
						]
					: [],
			);
			return { estimate, overwrites };
		},
		studioInputSchema,
		async runStudio(input: unknown, scope: Scope, approval?: {
			approvedRevision?: string;
			confirm?: (message: string, preview?: unknown) => Promise<boolean>;
			signal?: AbortSignal;
			started?: () => void;
		}) {
			const parsed = studioInputSchema.safeParse(input);
			if (!parsed.success) throw new CommandError("invalid-input", "Invalid Studio voice input.");
			let reviewed: z.output<typeof studioQuoteSchema> | undefined;
			try {
				const result = await open(scope).execute(parsed.data, {
					...scope, entryPoint: "studio", signal: approval?.signal,
					studio: {
						async approve(binding, plan, required) {
							const quote = studioQuoteSchema.parse(plan);
							reviewed = quote;
							const revision = createHash("sha256").update(binding).digest("hex");
							if (approval?.approvedRevision && approval.approvedRevision !== revision)
								throw new CommandError("conflict", "The narration plan changed. Request a new quote.");
							const budget = { estimate: quote.estimate, remainingBudget: quote.remainingBudget };
							if (!quote.canExecute)
								throw new CommandError("budget-exceeded", "A sufficient project budget is required.", { budget });
							if (required && (quote.maxCost === null || quote.maxCost < quote.estimate))
								throw new CommandError("confirmation-required", "Provide a cost ceiling that covers the estimate.", { budget });
							if (required && !approval?.approvedRevision) {
								const message = "Confirm narration generation.";
								await approval?.confirm?.(message, quote);
								throw new CommandError("confirmation-required", message, { currentRevision: revision });
							}
							approval?.started?.();
						},
					},
				});
				return parsed.data.estimateOnly ? studioQuoteSchema.parse(result) : studioOutputSchema.parse(result);
			} catch (error) {
				if ((approval?.approvedRevision && !reviewed) || error instanceof ReservationPlanChangedError)
					throw new CommandError("conflict", "The narration plan changed. Request a new quote.");
				if (error instanceof SpendingError) {
					if (error.code === "confirmation-required" && approval?.signal?.aborted)
						throw new CommandError("cancelled", "Narration generation was cancelled.");
					const code = error.code === "invalid-input" ? "budget-exceeded" : error.code;
					const estimate = error.estimate ?? reviewed?.estimate;
					const budget = estimate === undefined ? undefined
						: studioCosts.parse({ estimate, remainingBudget: error.remaining ?? null });
					throw new CommandError(code, code === "budget-exceeded"
						? "A sufficient project budget is required." : "Could not reserve or settle Studio narration.", { budget });
				}
				if (error instanceof NarrationRequestError)
					throw new CommandError("check-failed", "The narration estimate is unavailable.");
				if (error instanceof ScriptError)
					throw new CommandError(error.code, "Could not validate the video's script.");
				return mapNarrationError(error);
			}
		},
		async run(input: unknown, scope: Scope) {
			const parsed = parseInput(input);
			return outputSchema.parse(
				await open(scope, parsed.elevenlabsVoice)
					.execute(parsed, scope)
					.catch(mapNarrationError),
			);
		},
	};
}

const alignmentInput = inputSchema.omit({ elevenlabsVoice: true }).extend({
	openai: z.boolean().optional(),
	rebill: z.boolean().optional(),
});
const alignmentOutput = z.strictObject({
	estimate: usdMicros,
	result: z.strictObject({
		clips: z.array(z.strictObject({
			sceneId: z.string(), path: z.string(), usedFallback: z.boolean(),
			wordTimings: z.array(z.strictObject({
				word: z.string().min(1), startSeconds: z.number().nonnegative(), endSeconds: z.number().positive(),
			})),
		})),
	}).optional(),
});
type AlignmentScope = Parameters<AlignNarrationUseCase["execute"]>[1];

export function voiceAlignCommand(open: (scope: AlignmentScope, openai: boolean) => AlignNarrationUseCase) {
	function readInput(value: unknown) {
		const parsed = alignmentInput.safeParse(value);
		if (!parsed.success) throw new CommandError("invalid-input", "Provide a video slug and valid alignment options.");
		const { openai, ...input } = parsed.data;
		if (input.rebill && !openai) throw new CommandError("invalid-input", "--rebill requires --openai.");
		return { openai: openai ?? false, input };
	}

	return {
		name: "voice-align" as const,
		description: "Align narration word timings",
		effects: ["write-project-files", "runs-code", "paid-call"] as const,
		inputSchema: alignmentInput,
		outputSchema: alignmentOutput,
		cli: {
			positional: "videoSlug",
			usage: "voice-align <video-slug> [--scene <scene-id>] [--openai] [--rebill] [--estimate-only] [--max-cost <usd-micros>] [--json]",
			flags: {
				scene: { type: "string", description: "Align one scene" },
				openai: { type: "boolean", description: "Use paid OpenAI transcription" },
				rebill: { type: "boolean", description: "Allow another charge after interactive confirmation" },
				"estimate-only": { type: "boolean", description: "Quote alignment without calling a provider" },
				"max-cost": { type: "string", description: "Maximum cost in millionths of a US dollar" },
			},
			json: true,
		} as const,
		async prepare(value: unknown, scope: AlignmentScope) {
			const { openai, input } = readInput(value);
			const { estimate } = await open(scope, openai).prepare(input, scope).catch(mapNarrationError);
			return { estimate, overwrites: [] };
		},
		async run(value: unknown, scope: AlignmentScope) {
			const { openai, input } = readInput(value);
			return alignmentOutput.parse(await open(scope, openai).execute(input, scope).catch(mapNarrationError));
		},
	};
}

export function voiceAlignInstallCommand(install: (scope: Pick<AlignmentScope, "configuration" | "signal">) => Promise<void>) {
	const input = z.strictObject({});
	return {
		name: "voice-align-install" as const,
		description: "Install Whisper and its model for offline narration alignment",
		effects: ["runs-code"] as const,
		cliOnly: true,
		inputSchema: input,
		outputSchema: z.strictObject({ installed: z.literal(true) }),
		cli: { usage: "voice-align-install", flags: {}, json: false } as const,
		async run(value: unknown, scope: Pick<AlignmentScope, "configuration" | "signal">) {
			if (!input.safeParse(value).success) throw new CommandError("invalid-input", "Whisper installation accepts no arguments.");
			try {
				await install(scope);
				return { installed: true as const };
			} catch (error) {
				if (scope.signal?.aborted) throw new CommandError("cancelled", "Whisper installation was cancelled.");
				if (error instanceof NarrationError) return mapNarrationError(error);
				throw new CommandError("check-failed", "Could not install Whisper and verify its pinned model. Check the system prerequisites and user configuration directory.");
			}
		},
	};
}
