import {
	generationKey,
	type Permit,
	type ProviderFailure,
	type ReportedUsage,
} from "../../../providers/index.js";
import type { Cost, ProviderId } from "../../../shared/index.js";
import type { TimingWarning, WordTiming } from "../../domain/word-timing.js";

export type Voice = Readonly<{
	model: string;
	voiceId: string;
	language: string;
	settings: Readonly<Record<string, string | number | boolean>>;
}>;

export type NarrationRequest = Voice &
	Readonly<{
		narration: string;
		format: "wav";
		take: number;
	}>;

export type Synthesis =
	| Readonly<{
			kind: "succeeded";
			audio: Uint8Array;
			usage: ReportedUsage;
			wordTimings?: readonly WordTiming[];
			timingWarning?: TimingWarning;
	  }>
	| Readonly<{ kind: "refused-request"; usage: ReportedUsage }>
	| ProviderFailure;

export class NarrationRequestError extends Error {}

export interface SpeechSynthesizer {
	readonly provider: ProviderId;
	readonly requestVersion: string;
	readonly voice: Voice;
	estimate(request: NarrationRequest): Cost;
	synthesize(request: NarrationRequest, permit: Permit): Promise<Synthesis>;
}

export function narrationKey(
	synthesizer: Pick<SpeechSynthesizer, "provider" | "requestVersion">,
	request: NarrationRequest,
) {
	const { narration, language, model, voiceId, settings, take, format } =
		request;
	return generationKey(
		"speech-synthesizer",
		synthesizer.provider,
		synthesizer.requestVersion,
		{ narration, language, model, voiceId, settings, take, format },
	);
}
