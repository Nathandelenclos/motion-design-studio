import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { pcm24kWave } from "../../src/narration/domain/pcm-wave.js";
import { ElevenLabsSpeechSynthesizer } from "../../src/narration/infrastructure/elevenlabs-speech-synthesizer.js";
import { createGuardedElevenLabsTransport } from "../../src/providers/infrastructure/guarded-elevenlabs-transport.js";

export function elevenLabsSpeechFixture(syntheticFetch: typeof fetch) {
  const canary = randomUUID();
  const fetcher = vi.fn(syntheticFetch);
  const key = vi.fn(() => canary);
  const transport = createGuardedElevenLabsTransport(fetcher, key);
  return {
    canary,
    fetcher,
    key,
    transport,
    open: (voiceId: string) => new ElevenLabsSpeechSynthesizer(voiceId, transport),
  };
}

export function elevenLabsWaveBase64() {
  const pcm = new Uint8Array(48_000);
  return Buffer.from(pcm24kWave([pcm], pcm.length)).toString("base64");
}
