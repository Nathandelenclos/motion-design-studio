import { expect, it, vi } from "vitest";
import type { Permit } from "../../../providers/index.js";
import { readGenerationKey, wavDurationSeconds } from "../../../shared/index.js";
import { type SoundEffectGenerator, soundEffectKey, type SoundEffectRequest } from "./sound-effect-generator.js";

export const soundEffectRequest = {
  text: "A distinct mechanical click",
  durationSeconds: 3,
  model: "eleven_text_to_sound_v2",
  format: "wav_24000",
  settings: { loop: false, promptInfluence: 0.3 },
  take: 1,
} satisfies SoundEffectRequest;

export function soundEffectGeneratorContract(makeGenerator: () => SoundEffectGenerator) {
  function permitFor(generator: SoundEffectGenerator): Permit {
    let used = false;
    return {
      consume: vi.fn(async () => {
        if (used) throw new Error("Claim already used.");
        used = true;
      }),
      provider: generator.provider,
      generationKey: soundEffectKey(generator, soundEffectRequest),
      signal: new AbortController().signal,
      callId: "944fceec-5ac3-4f20-a4c6-f24c686316c5",
    };
  }

  it("quotes the effect and returns playable audio with reported usage after consuming the claim", async () => {
    const generator = makeGenerator();
    const consume = vi.fn(async () => {});
    const request = soundEffectRequest;
    const permit: Permit = {
      consume,
      provider: generator.provider,
      generationKey: soundEffectKey(generator, request),
      signal: new AbortController().signal,
      callId: "944fceec-5ac3-4f20-a4c6-f24c686316c5",
    };
    const estimate = generator.estimate(request);
    expect(consume).not.toHaveBeenCalled();
    const result = await generator.generate(request, permit);
    expect(consume).toHaveBeenCalledOnce();
    expect(result.kind).toBe("succeeded");
    if (result.kind !== "succeeded") return;
    expect(wavDurationSeconds(result.audio)).toBe(request.durationSeconds);
    expect(result.usage.cost).toBeLessThanOrEqual(estimate);
    expect(result.usage.units).toMatchObject({ seconds: request.durationSeconds });
  });

  it("refuses a permit bound to a different request", async () => {
    const generator = makeGenerator();
    const permit = permitFor(generator);
    await expect(generator.generate(soundEffectRequest, { ...permit, generationKey: readGenerationKey("b".repeat(64)) }))
      .resolves.toEqual({ kind: "refused-request" });
    expect(permit.consume).not.toHaveBeenCalled();
  });

  it("does not consume a cancelled permit", async () => {
    const generator = makeGenerator();
    const permit = permitFor(generator);
    await expect(generator.generate(soundEffectRequest, { ...permit, signal: AbortSignal.abort() }))
      .resolves.toEqual({ kind: "cancelled" });
    expect(permit.consume).not.toHaveBeenCalled();
  });

  it("refuses to reuse a permit", async () => {
    const generator = makeGenerator();
    const permit = permitFor(generator);
    await expect(generator.generate(soundEffectRequest, permit)).resolves.toMatchObject({ kind: "succeeded" });
    await expect(generator.generate(soundEffectRequest, permit)).resolves.toEqual({ kind: "refused-request" });
  });
}
