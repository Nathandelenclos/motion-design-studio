import type { GenerationKey } from "../../shared/index.js";
import type { ProviderFailure } from "../domain/provider-result.js";
import type { Permit } from "./permit.js";

// OpenAI retires this model on 2027-02-26. Local Whisper is the default alignment path.
export const openAiTranscriptionModel = "whisper-1";
export const maxOpenAiTranscriptionBytes = 25_000_000;

export type OpenAiTranscriptionTransport = (
	permit: Permit,
	key: GenerationKey,
	audio: Uint8Array,
) => Promise<{ kind: "received"; body: unknown } | ProviderFailure>;
