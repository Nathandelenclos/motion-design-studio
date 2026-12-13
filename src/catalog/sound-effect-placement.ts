import { z } from "zod";
import { soundEffectPlacementSchema } from "../sound-effects/index.js";
import type { PlaceSoundEffectUseCase } from "./application/use-cases/place-sound-effect.js";
import { CommandError } from "./command.js";
import { documentRevision } from "./document-write.js";

const inputSchema = z.strictObject({
  videoSlug: z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  placement: soundEffectPlacementSchema,
  expectedRevision: documentRevision.optional(),
});
const outputSchema = z.strictObject({ path: z.string(), revision: documentRevision });

export function soundEffectPlaceCommand(place: PlaceSoundEffectUseCase) {
  function parse(value: unknown) {
    const input = inputSchema.safeParse(value);
    if (!input.success) throw new CommandError("invalid-input", "Provide a video slug and a valid sound effect placement.");
    return input.data;
  }

  return {
    name: "sfx" as const,
    description: "Place a local sound effect on the video timeline",
    effects: ["write-project-files"] as const,
    inputSchema,
    outputSchema,
    cli: {
      usage: "sfx --input-json <object|-> [--json]",
      flags: { "input-json": { type: "string" } },
      json: true,
    } as const,
    prepare(value: unknown, scope: Parameters<PlaceSoundEffectUseCase["prepare"]>[1]) {
      return place.prepare(parse(value), scope);
    },
    async run(value: unknown, scope: Parameters<PlaceSoundEffectUseCase["execute"]>[1]) {
      return outputSchema.parse(await place.execute(parse(value), scope));
    },
  };
}
