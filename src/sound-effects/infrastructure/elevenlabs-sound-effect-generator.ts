import type { Permit, SendSoundEffectRequest } from "../../providers/index.js";
import { cost, wavDurationSeconds } from "../../shared/index.js";
import {
  maxSoundEffectDuration,
  type SoundEffectGenerator,
  soundEffectKey,
  type SoundEffectRequest,
} from "../application/ports/sound-effect-generator.js";

// https://elevenlabs.io/pricing/api lists $0.12 per minute of sound effects.
const perSecond = 2_000;

export class ElevenLabsSoundEffectGenerator implements SoundEffectGenerator {
  readonly provider = "elevenlabs";
  readonly requestVersion = "2";

  constructor(private readonly send: SendSoundEffectRequest) {}

  estimate() {
    // Reserve the endpoint's maximum clip duration because settlement uses the returned WAV.
    return cost(maxSoundEffectDuration * perSecond);
  }

  async generate(request: SoundEffectRequest, permit: Permit) {
    const key = soundEffectKey(this, request);
    if (permit.signal.aborted) return { kind: "cancelled" as const };
    if (permit.provider !== this.provider || permit.generationKey !== key) return { kind: "refused-request" as const };
    const result = await this.send(permit, key, request);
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
