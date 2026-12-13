import type { GenerationKey } from "../../shared/index.js";
import type { ProviderFailure } from "../domain/provider-result.js";
import type { Permit } from "./permit.js";

export type SendTimedSpeechRequest = (
	permit: Permit,
	key: GenerationKey,
	request: Readonly<{ voiceId: string; text: string; model: string }>,
) => Promise<
	| Readonly<{ kind: "received"; credits: number; body: unknown }>
	| ProviderFailure
>;

export type SendSoundEffectRequest = (
	permit: Permit,
	key: GenerationKey,
	request: Readonly<{
		text: string; model: string; durationSeconds: number; format: "wav_24000";
		settings: Readonly<{ loop: boolean; promptInfluence: number }>;
	}>,
) => Promise<
	| Readonly<{ kind: "received"; credits: number; audio: Uint8Array }>
	| ProviderFailure
>;
