import { z } from "zod";
import { generationKey, type Permit, type ProviderFailure, type ReportedUsage } from "../../../providers/index.js";
import type { Cost, ProviderId } from "../../../shared/index.js";

export const maxSoundEffectDuration = 30;
export const soundEffectRequestSchema = z.strictObject({
  text: z.string().min(1).max(500),
  durationSeconds: z.number().min(0.5).max(maxSoundEffectDuration),
  model: z.literal("eleven_text_to_sound_v2"),
  format: z.literal("wav_24000"),
  settings: z.strictObject({ loop: z.boolean(), promptInfluence: z.number().min(0).max(1) }),
  take: z.int().positive(),
});
export type SoundEffectRequest = Readonly<z.infer<typeof soundEffectRequestSchema>>;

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
