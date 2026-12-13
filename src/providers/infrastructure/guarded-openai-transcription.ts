import {
	maxOpenAiTranscriptionBytes, openAiTranscriptionModel, type OpenAiTranscriptionTransport,
} from "../application/openai-transcription.js";
import type { ProviderKey } from "../domain/provider-key.js";
import { openAiOrigin, openAiRejection, openAiRequestHeaders, probeOpenAiModel, readOpenAiJson, readOpenAiKey } from "./openai-request.js";

export function createGuardedOpenAiTranscription(
	fetcher: typeof fetch,
	readKey: () => ProviderKey | undefined,
): OpenAiTranscriptionTransport {
	return async (permit, key, audio) => {
		if (permit.provider !== "openai" || permit.generationKey !== key ||
			!audio.byteLength || audio.byteLength > maxOpenAiTranscriptionBytes)
			return { kind: "refused-request" };
		if (permit.signal.aborted) return { kind: "cancelled" };
		try {
			await permit.consume();
		} catch {
			return { kind: permit.signal.aborted ? "cancelled" : "refused-request" };
		}
		const headers = openAiRequestHeaders(readKey, permit.callId);
		if (!headers) return { kind: "missing-key" };
		const probeSignal = AbortSignal.any([permit.signal, AbortSignal.timeout(10_000)]);
		try {
			const probe = await probeOpenAiModel(fetcher, openAiTranscriptionModel, headers, probeSignal);
			if (permit.signal.aborted) return { kind: "cancelled" };
			if (probe !== "available") return { kind: probe };
		} catch {
			return { kind: permit.signal.aborted ? "cancelled" : "unreachable" };
		}
		const body = new FormData();
		body.set("file", new Blob([new Uint8Array(audio)], { type: "audio/wav" }), "narration.wav");
		body.set("model", openAiTranscriptionModel);
		body.set("response_format", "verbose_json");
		body.append("timestamp_granularities[]", "word");
		const signal = AbortSignal.any([permit.signal, AbortSignal.timeout(120_000)]);
		if (signal.aborted) return { kind: "cancelled" };
		try {
			const response = await fetcher(`${openAiOrigin}/v1/audio/transcriptions`, {
				method: "POST", headers, body, redirect: "error", signal,
			});
			try {
				if (signal.aborted || response.redirected) return { kind: "uncertain" };
				if (response.status !== 200)
					return { kind: await openAiRejection(response) ?? "uncertain" };
				const received = await readOpenAiJson(response, 2 * 1024 * 1024);
				return signal.aborted ? { kind: "uncertain" } : { kind: "received", body: received };
			} finally {
				void response.body?.cancel().catch(() => undefined);
			}
		} catch {
			return { kind: "uncertain" };
		}
	};
}

export const openAiTranscriptionTransport = createGuardedOpenAiTranscription(
	(...args) => fetch(...args), readOpenAiKey,
);
