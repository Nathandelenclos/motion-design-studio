import {
	generationKey,
	type Permit,
	type ProviderFailure,
	type ReportedUsage,
} from "../../../providers/index.js";
import type { Cost, ProviderId } from "../../../shared/index.js";

export type Voice = Readonly<{
	model: string;
	voiceId: string;
	language: string;
	settings: Readonly<Record<string, string | number | boolean>>;
}>;

export type NarrationRequest = Voice &
	Readonly<{
		narration: string;
		videoSlug: string;
		sceneId: string;
		format: "wav";
		take: number;
	}>;

export type Synthesis =
	| Readonly<{
			kind: "succeeded";
			audio: Uint8Array;
			usage: ReportedUsage;
	  }>
	| Readonly<{ kind: "incomplete"; usage: ReportedUsage }>
	| ProviderFailure;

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
	return generationKey(
		"speech-synthesizer",
		synthesizer.provider,
		synthesizer.requestVersion,
		request,
	);
}
