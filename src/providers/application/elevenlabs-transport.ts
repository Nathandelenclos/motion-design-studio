import type { GenerationKey } from "../../shared/index.js";
import type { ProviderFailure } from "../domain/provider-result.js";
import type { Permit } from "./permit.js";

export type ElevenLabsTransport = (
	permit: Permit,
	key: GenerationKey,
	request: Readonly<{ voiceId: string; text: string; model: string }>,
) => Promise<
	| Readonly<{ kind: "received"; credits: number; body: unknown }>
	| ProviderFailure
>;
