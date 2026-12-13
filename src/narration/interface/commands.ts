import { z } from "zod";
import { CommandError } from "../../catalog/command.js";
import { NarrationError } from "../application/narration-error.js";
import { NarrationRequestError } from "../application/ports/speech-synthesizer.js";
import type { GenerateNarrationUseCase } from "../application/use-cases/generate-narration.js";

const usdMicros = z.int().nonnegative();
const inputSchema = z.strictObject({
	videoSlug: z
		.string()
		.max(64)
		.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
	estimateOnly: z.boolean().optional(),
	maxCost: usdMicros.optional(),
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
			"Provide a video slug and a non-negative --max-cost in USD micros.",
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
	openNarration: (scope: Scope) => GenerateNarrationUseCase,
) {
	return {
		name: "voice" as const,
		description: "Generate narration clips for a video",
		effects: ["write-project-files", "paid-call"] as const,
		inputSchema,
		outputSchema,
		cli: {
			positional: "videoSlug",
			usage:
				"voice <video-slug> [--estimate-only] [--max-cost <usd-micros>] [--json]",
			flags: {
				"estimate-only": {
					type: "boolean",
					description: "Quote missing clips without generating audio",
				},
				"max-cost": {
					type: "string",
					description: "Maximum cost in millionths of a US dollar",
				},
			},
			json: true,
		} as const,
		async prepare(input: unknown, scope: Scope) {
			const { videoSlug } = parseInput(input);
			const { plan, estimate } = await openNarration(scope)
				.prepare(videoSlug, scope)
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
			return outputSchema.parse(
				await openNarration(scope)
					.execute(parseInput(input), scope)
					.catch(mapNarrationError),
			);
		},
	};
}
