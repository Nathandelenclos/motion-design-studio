import type { Cost, GenerationKey } from "../../../shared/index.js";
import type { Usage } from "../../../spending/index.js";
import type { SoundEffectGenerator, SoundEffectRequest } from "./sound-effect-generator.js";

export type SoundEffectReceipt = Readonly<{ callId: string; actualCost: Cost; usage: Usage }>;
type Generation = Pick<SoundEffectGenerator, "provider" | "requestVersion"> & { request: SoundEffectRequest };
export type GeneratedSoundEffect = SoundEffectReceipt & Readonly<{
  path: string; durationSeconds: number; provider: Generation["provider"];
}>;

export interface SoundEffectLibrary {
  read(key: GenerationKey): Promise<GeneratedSoundEffect | undefined>;
  publish(key: GenerationKey, audio: Uint8Array, receipt: SoundEffectReceipt & Generation): Promise<GeneratedSoundEffect>;
}
