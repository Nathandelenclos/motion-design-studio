import { expect, it, vi } from "vitest";
import { pcm24kWave } from "../domain/pcm-wave.js";
import { ProviderKey } from "../../providers/index.js";
import { alignmentPermit, alignmentRequest, wordAlignerContract } from "../application/ports/word-aligner.contract.js";
import { OpenAiWordAligner } from "./openai-word-aligner.js";
import { WhisperCppWordAligner } from "./whisper-cpp-word-aligner.js";
import { whisperPcm } from "./whisper-pcm.js";
import { readPcmWave } from "../../shared/index.js";
import { openAiFixture } from "../../../test/fixtures/word-aligners.js";

wordAlignerContract(() => {
	const transcribe = vi.fn(async () => [{
		text: " hello", startMs: 100, endMs: 600, confidence: null, timestampMs: null,
	}]);
	return { aligner: new WhisperCppWordAligner(transcribe), contacted: () => transcribe.mock.calls.length > 0 };
});

wordAlignerContract(() => {
	const { send, fetcher } = openAiFixture();
	return { aligner: new OpenAiWordAligner(send), contacted: () => fetcher.mock.calls.length > 0 };
});

it("uploads only the WAV and fixed transcription parameters after the free probe", async () => {
	const { fetcher, send } = openAiFixture(new ProviderKey("test-credential"));
	const aligner = new OpenAiWordAligner(send);
	expect(aligner.estimate(alignmentRequest)).toBe(100);
	const permit = alignmentPermit(aligner);
	await expect(aligner.align(alignmentRequest, permit)).resolves.toMatchObject({
		usage: { cost: 100, units: { seconds: 1 } },
	});
	expect(fetcher.mock.calls.map(([url, request]) => [url, request.method, request.redirect])).toEqual([
		["https://api.openai.com/v1/models/whisper-1", "GET", "error"],
		["https://api.openai.com/v1/audio/transcriptions", "POST", "error"],
	]);
	for (const [, request] of fetcher.mock.calls) {
		expect(request.headers).toEqual({ Authorization: "Bearer test-credential", "X-Client-Request-Id": permit.callId });
		expect(request.signal?.aborted).toBe(false);
	}
	const form = fetcher.mock.calls[1][1].body as FormData;
	expect([...form.keys()]).toEqual(["file", "model", "response_format", "timestamp_granularities[]"]);
	expect(form.get("model")).toBe("whisper-1");
	expect(form.get("response_format")).toBe("verbose_json");
	expect(form.getAll("timestamp_granularities[]")).toEqual(["word"]);
	expect(new Uint8Array(await (form.get("file") as File).arrayBuffer())).toEqual(new Uint8Array(alignmentRequest.audio));
});

it("treats a failed transcription after a successful probe as uncertain without retrying", async () => {
	const { fetcher, send } = openAiFixture(undefined, async () => new Response(null, { status: 503 }));
	const aligner = new OpenAiWordAligner(send);
	await expect(aligner.align(alignmentRequest, alignmentPermit(aligner))).resolves.toEqual({ kind: "uncertain" });
	expect(fetcher).toHaveBeenCalledTimes(2);
});

it("converts 24 kHz narration to one second of 16 kHz mono PCM", () => {
	const samples = new Uint8Array(48_000);
	expect(readPcmWave(whisperPcm(pcm24kWave([samples], samples.byteLength)))).toMatchObject({
		sampleRate: 16_000, channels: 1, bits: 16, frames: 16_000,
	});
});
