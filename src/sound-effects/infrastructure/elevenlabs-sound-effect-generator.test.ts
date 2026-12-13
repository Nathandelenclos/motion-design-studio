import { describe } from "vitest";
import { createExampleMusic } from "../../music/index.js";
import { cost } from "../../shared/index.js";
import { soundEffectGeneratorContract } from "../application/ports/sound-effect-generator.contract.js";
import { soundEffectKey, type SoundEffectGenerator } from "../application/ports/sound-effect-generator.js";
import { ElevenLabsSoundEffectGenerator } from "./elevenlabs-sound-effect-generator.js";

describe("ElevenLabs sound effects", () => {
  soundEffectGeneratorContract(() => new ElevenLabsSoundEffectGenerator(
    async (permit) => {
      try {
        await permit.consume();
      } catch {
        return { kind: "refused-request" };
      }
      return { kind: "received", audio: createExampleMusic().audio, credits: 120 };
    },
  ));
});

describe("in-memory sound effect generator", () => {
  soundEffectGeneratorContract(() => {
    const generator: SoundEffectGenerator = {
      provider: "elevenlabs",
      requestVersion: "fake",
      estimate: () => cost(6000),
      async generate(request, permit) {
        if (permit.signal.aborted) return { kind: "cancelled" };
        if (permit.generationKey !== soundEffectKey(this, request)) return { kind: "refused-request" };
        try {
          await permit.consume();
        } catch {
          return { kind: "refused-request" };
        }
        return { kind: "succeeded", audio: createExampleMusic().audio, usage: { cost: cost(6000), units: { credits: 120, seconds: 3 } } };
      },
    };
    return generator;
  });
});
