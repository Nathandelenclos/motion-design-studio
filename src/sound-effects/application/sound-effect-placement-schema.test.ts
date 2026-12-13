import { expect, it } from "vitest";
import { soundEffectPlacementSchema } from "./sound-effect-placement-schema.js";

it.each(["library/sfx/../click.wav", "https://example.test/click.wav", "/tmp/click.wav",
  "library/sfx/folder\\click.wav", "library/sfx/%2e%2e/click.wav"])("rejects %s", (path) => {
  expect(soundEffectPlacementSchema.safeParse({ path, durationInFrames: 8, frame: 0 }).success).toBe(false);
});
