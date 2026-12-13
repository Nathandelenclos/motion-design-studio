import { expect, it, vi } from "vitest";
import { readGenerationKey } from "../../shared/index.js";
import type { Permit } from "../application/permit.js";
import { createGuardedSoundEffectTransport } from "./guarded-elevenlabs-transport.js";

const request = { text: "Mechanical click", model: "eleven_text_to_sound_v2", durationSeconds: 1 };
const generationKey = readGenerationKey("a".repeat(64));
const permit: Permit = {
  provider: "elevenlabs",
  callId: "944fceec-5ac3-4f20-a4c6-f24c686316c5",
  generationKey,
  signal: new AbortController().signal,
  consume: vi.fn(async () => {}),
};

it("refuses a mismatched sound effect claim before reading credentials", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const readKey = vi.fn(() => "synthetic-credential");
  const send = createGuardedSoundEffectTransport(fetcher, readKey);
  await expect(send(permit, readGenerationKey("b".repeat(64)), request)).resolves.toEqual({ kind: "refused-request" });
  expect(readKey).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([null, "40"])("reads the sound effect response with receipt %s", async (credits) => {
  const audio = Uint8Array.of(1, 2, 3);
  const fetcher = vi.fn<typeof fetch>(async () => new Response(audio, {
    headers: credits ? { "character-cost": credits } : {},
  }));
  const send = createGuardedSoundEffectTransport(fetcher, () => "synthetic-credential");
  await expect(send(permit, generationKey, request)).resolves.toEqual(credits
    ? { kind: "received", audio, credits: Number(credits) }
    : { kind: "uncertain" });
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    "https://api.elevenlabs.io/v1/sound-generation?output_format=wav_24000",
    expect.objectContaining({ method: "POST", redirect: "error", body: JSON.stringify({
      text: request.text, model_id: request.model, duration_seconds: request.durationSeconds,
    }) }),
  );
});
