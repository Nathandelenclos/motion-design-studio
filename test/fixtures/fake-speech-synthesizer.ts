import type { Permit } from "../../src/providers/index.js";
import { cost } from "../../src/shared/index.js";
import {
  narrationKey,
  type NarrationRequest,
  type SpeechSynthesizer,
  type Synthesis,
} from "../../src/narration/index.js";

export class FakeSpeechSynthesizer implements SpeechSynthesizer {
  readonly provider = "openai" as const;
  readonly requestVersion = "fake-v1";
  readonly voice = { model: "fake-speech", voiceId: "fake-voice", language: "en", settings: {} };
  attempts = 0;

  constructor(private readonly respond: (request: NarrationRequest, signal: AbortSignal) => Synthesis | Promise<Synthesis> = fakeSynthesis) {}

  estimate(request: NarrationRequest) {
    return cost(request.narration.length * 2);
  }

  async synthesize(request: NarrationRequest, permit: Permit): Promise<Synthesis> {
    if (permit.signal.aborted) return { kind: "cancelled" };
    if (permit.provider !== this.provider || permit.generationKey !== narrationKey(this, request)) {
      return { kind: "refused-request" };
    }
    try {
      await permit.consume();
    } catch {
      return { kind: "refused-request" };
    }
    if (permit.signal.aborted) return { kind: "cancelled" };
    this.attempts++;
    return this.respond(request, permit.signal);
  }
}

export function fakeSynthesis({ narration }: NarrationRequest): Synthesis {
  return {
    kind: "succeeded",
    audio: oneSecondWav(),
    usage: { units: { characters: narration.length }, cost: cost(narration.length) },
  };
}

export function oneSecondWav(): Uint8Array {
  const rate = 8000;
  const bytes = Buffer.alloc(44 + rate, 128);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate, 28);
  bytes.writeUInt16LE(1, 32);
  bytes.writeUInt16LE(8, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(rate, 40);
  return bytes;
}
