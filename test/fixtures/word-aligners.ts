import { vi } from "vitest";
import { OpenAiWordAligner } from "../../src/narration/infrastructure/openai-word-aligner.js";
import { WhisperCppWordAligner } from "../../src/narration/infrastructure/whisper-cpp-word-aligner.js";
import { ProviderKey } from "../../src/providers/index.js";
import { createGuardedOpenAiTranscription } from "../../src/providers/infrastructure/guarded-openai-transcription.js";

export function openAiFixture(
	key = new ProviderKey("test-key"),
	transcribe = async () => Response.json({
		usage: { type: "duration", seconds: 1 },
		words: [{ word: "hello", start: 0.1, end: 0.6 }],
	}),
) {
	const fetcher = vi.fn(async (_url: string, request: RequestInit) =>
		request.method === "GET" ? new Response(null, { status: 200 }) : transcribe());
	const send = createGuardedOpenAiTranscription(fetcher as typeof fetch, () => key);
	return { fetcher, send, aligner: new OpenAiWordAligner(send) };
}

export function localWordAligner(transcribe: ConstructorParameters<typeof WhisperCppWordAligner>[0]) {
	return new WhisperCppWordAligner(transcribe);
}
