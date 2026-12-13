import { expect, it, vi } from "vitest";
import { readGenerationKey } from "../../shared/index.js";
import type { Permit } from "../application/permit.js";
import { createGuardedSoundEffectTransport } from "./guarded-elevenlabs-transport.js";

const request = {
  text: "Mechanical click", model: "eleven_text_to_sound_v2", durationSeconds: 1,
  format: "wav_24000", settings: { loop: false, promptInfluence: 0.3 },
} as const;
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
      loop: false, prompt_influence: 0.3,
    }) }),
  );
});

it("does not read the credential after cancellation", async () => {
  const fetcher = vi.fn<typeof fetch>();
  const readKey = vi.fn(() => "synthetic-credential");
  const send = createGuardedSoundEffectTransport(fetcher, readKey);
  await expect(send({ ...permit, signal: AbortSignal.abort() }, generationKey, request))
    .resolves.toEqual({ kind: "cancelled" });
  expect(readKey).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});

it("keeps the credential in the authentication header and out of the result", async () => {
  const canary = "synthetic-credential-canary";
  const readKey = vi.fn(() => canary);
  const fetcher = vi.fn<typeof fetch>(async () =>
    new Response(canary, { status: 401 }),
  );
  const send = createGuardedSoundEffectTransport(fetcher, readKey);
  await expect(send(permit, generationKey, request)).resolves.toEqual({ kind: "key-rejected" });
  const [url, options] = fetcher.mock.calls[0];
  expect(new Headers(options?.headers).get("xi-api-key")).toBe(canary);
  expect(`${url}${options?.body}`).not.toContain(canary);
  expect(readKey).toHaveBeenCalledOnce();
});

it("refuses a spent sound effect permit without a second request or credential read", async () => {
  const readKey = vi.fn(() => "synthetic-credential");
  const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 401 }));
  const send = createGuardedSoundEffectTransport(fetcher, readKey);
  const consume = vi.fn<Permit["consume"]>(async () => { throw new Error("Claim already used."); })
    .mockResolvedValueOnce(undefined);
  const once = { ...permit, consume };
  await expect(send(once, generationKey, request)).resolves.toEqual({ kind: "key-rejected" });
  await expect(send(once, generationKey, request)).resolves.toEqual({ kind: "refused-request" });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(readKey).toHaveBeenCalledOnce();
});
