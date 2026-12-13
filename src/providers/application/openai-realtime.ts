import type { GenerationKey } from "../../shared/index.js";
import type { ProviderFailure } from "../domain/provider-result.js";
import type { Permit } from "./permit.js";

export const openAiRealtimeModel = "gpt-realtime-2.1-mini";
export const openAiRealtimeVoices = [
	"alloy",
	"ash",
	"ballad",
	"coral",
	"echo",
	"sage",
	"shimmer",
	"verse",
	"marin",
	"cedar",
] as const;

export type OpenAiRealtimeRequest = Readonly<{
	model: string;
	voice: string;
	instructions: string;
	narration: string;
	maxOutputTokens: number;
}>;

export type RealtimeEvent = Readonly<
	Record<string, unknown> & { type: string }
>;

export type OpenAiRealtimeTransport = <Result>(
	permit: Permit,
	key: GenerationKey,
	request: OpenAiRealtimeRequest,
	receive: (
		event: RealtimeEvent,
		session: Readonly<{ send(): void; start(): void }>,
	) => Result | undefined,
) => Promise<Result | ProviderFailure>;

export function realtimeSettings(request: OpenAiRealtimeRequest) {
	return {
		type: "realtime",
		output_modalities: ["audio"],
		audio: {
			input: { turn_detection: null },
			output: {
				format: { type: "audio/pcm", rate: 24000 },
				voice: request.voice,
			},
		},
		tools: [],
		tool_choice: "none",
		truncation: "disabled",
		instructions: request.instructions,
		max_output_tokens: request.maxOutputTokens,
	};
}

export function acceptsOpenAiVoice(voice: string): boolean {
	return openAiRealtimeVoices.some((allowed) => allowed === voice);
}
