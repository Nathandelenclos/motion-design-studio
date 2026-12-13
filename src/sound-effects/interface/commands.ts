import { z } from "zod";
import { CommandError } from "../../catalog/command.js";
import { maxSoundEffectDuration } from "../application/ports/sound-effect-generator.js";
import { type GenerateSoundEffectUseCase, SoundEffectError } from "../application/use-cases/generate-sound-effect.js";

const inputSchema = z.strictObject({
  text: z.string().trim().min(1).max(500),
  durationSeconds: z.number().min(0.5).max(maxSoundEffectDuration),
  take: z.int().positive().optional(),
  estimateOnly: z.boolean().optional(),
  maxCost: z.int().nonnegative().optional(),
});
const outputSchema = z.strictObject({
  estimate: z.int().nonnegative(),
  result: z.strictObject({
    path: z.string(),
    durationSeconds: z.number().positive(),
    chargedOverEstimate: z.boolean().optional(),
  }).optional(),
});

type Scope = Parameters<GenerateSoundEffectUseCase["execute"]>[1] & {
  project: string;
  configuration?: string;
};

function parse(value: unknown) {
  const input = inputSchema.safeParse(value);
  if (!input.success) {
    throw new CommandError("invalid-input", "Provide a prompt, duration and valid cost options.");
  }
  return input.data;
}

function mapError(error: unknown): never {
  if (error instanceof SoundEffectError) throw new CommandError(error.code, error.message);
  throw error;
}

export function soundEffectGenerateCommand(open: (scope: Scope) => GenerateSoundEffectUseCase) {
  return {
    name: "sfx-generate" as const,
    description: "Generate a cached local sound effect",
    effects: ["write-project-files", "paid-call"] as const,
    inputSchema,
    outputSchema,
    cli: {
      positional: "text",
      usage: "sfx-generate <text> --duration <seconds> [--take <number>] [--estimate-only] [--max-cost <usd-micros>] [--json]",
      flags: {
        duration: { type: "string", description: "Length of the effect in seconds (0.5–30)" },
        take: { type: "string", description: "Generate or reuse a specific take, default 1" },
        "estimate-only": { type: "boolean", description: "Quote the cost without generating audio" },
        "max-cost": { type: "string", description: "Maximum cost in millionths of a US dollar" },
      },
      json: true,
    } as const,
    async prepare(value: unknown, scope: Scope) {
      const input = parse(value);
      const { estimate } = await open(scope).prepare(input).catch(mapError);
      return { estimate, overwrites: [] };
    },
    async run(value: unknown, scope: Scope) {
      const input = parse(value);
      return outputSchema.parse(await open(scope).execute(input, scope).catch(mapError));
    },
  };
}
