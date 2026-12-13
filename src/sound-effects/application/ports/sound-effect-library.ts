import type { Cost, GenerationKey } from "../../../shared/index.js";
import type { Usage } from "../../../spending/index.js";

export type SoundEffectReceipt = Readonly<{ callId: string; actualCost: Cost; usage: Usage }>;
export type GeneratedSoundEffect = SoundEffectReceipt & Readonly<{ path: string; durationSeconds: number }>;

export interface SoundEffectLibrary {
  read(key: GenerationKey): Promise<GeneratedSoundEffect | undefined>;
  publish(key: GenerationKey, audio: Uint8Array, receipt: SoundEffectReceipt): Promise<GeneratedSoundEffect>;
}
