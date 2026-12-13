import type { Permit, SendSoundEffectRequest } from "../../providers/index.js";
import { cost, wavDurationSeconds } from "../../shared/index.js";
import {
  type SoundEffectGenerator,
  soundEffectKey,
  type SoundEffectRequest,
} from "../application/ports/sound-effect-generator.js";

// https://elevenlabs.io/pricing/api lists $0.12 per minute of sound effects.
const perSecond = 2_000;

export class ElevenLabsSoundEffectGenerator implements SoundEffectGenerator {
  readonly provider = "elevenlabs";
  readonly requestVersion = "1";

  constructor(private readonly send: SendSoundEffectRequest) {}

  estimate(request: SoundEffectRequest) {
    return cost(Math.ceil(request.durationSeconds * perSecond));
  }

  async generate(request: SoundEffectRequest, permit: Permit) {
    const result = await this.send(permit, soundEffectKey(this, request), request);
    if (result.kind !== "received") return result;
    try {
      const { audio, credits } = result;
      const seconds = wavDurationSeconds(audio);
      return {
        kind: "succeeded" as const,
        audio,
        usage: {
          cost: cost(Math.ceil(seconds * perSecond)),
          units: { credits, seconds },
        },
      };
    } catch {
      return { kind: "uncertain" as const };
    }
  }
}
