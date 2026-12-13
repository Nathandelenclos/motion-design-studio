import { z } from "zod";
import { maxProjectSlugLength, projectSlugPattern } from "../../shared/index.js";
import { CommandError } from "../../catalog/command.js";
import { NarrationError } from "../application/narration-error.js";
import { NarrationRequestError } from "../application/ports/speech-synthesizer.js";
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
const outputSchema = z.strictObject({
	estimate: usdMicros,
	result: z
		.strictObject({
			clips: z.array(
				z.strictObject({
					sceneId: z.string(),
					path: z.string(),
					durationSeconds: z.number().positive(),
					startSeconds: z.number().nonnegative(),
					timingWarning: z.enum(["adjusted", "unavailable"]).optional(),
				}),
			),
		})
		.optional(),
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
	if (error instanceof NarrationError)
		throw new CommandError(error.code, error.message);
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
