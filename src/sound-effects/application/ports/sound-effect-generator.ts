import { generationKey, type Permit, type ProviderFailure, type ReportedUsage } from "../../../providers/index.js";
import type { Cost, ProviderId } from "../../../shared/index.js";

export type SoundEffectRequest = Readonly<{
  text: string;
  durationSeconds: number;
  model: "eleven_text_to_sound_v2";
  format: "wav_24000";
  take: number;
}>;

export type SoundEffectGenerator = Readonly<{
  provider: ProviderId;
  requestVersion: string;
  estimate(request: SoundEffectRequest): Cost;
  generate(request: SoundEffectRequest, permit: Permit): Promise<
    ProviderFailure | Readonly<{ kind: "succeeded"; audio: Uint8Array; usage: ReportedUsage }>
  >;
}>;

export function soundEffectKey(generator: Pick<SoundEffectGenerator, "provider" | "requestVersion">, request: SoundEffectRequest) {
  return generationKey("sound-effect-generator", generator.provider, generator.requestVersion, request);
}
