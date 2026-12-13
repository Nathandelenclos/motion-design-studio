import type { Caption } from "@remotion/captions";
import { z } from "zod";
import {
	maxOpenAiTranscriptionBytes, openAiTranscriptionModel,
	type OpenAiTranscriptionTransport, type Permit,
} from "../../providers/index.js";
import { cost, wavDurationSeconds } from "../../shared/index.js";
import { NarrationError } from "../application/narration-error.js";
import { alignmentAudioDigest, alignmentKey, type AlignmentAudio, type AlignmentRequest, type WordAligner } from "../application/ports/word-aligner.js";
import { narrationWords } from "../domain/word-timing.js";
import { captionWords } from "./whisper-captions.js";

// https://developers.openai.com/api/docs/models/whisper-1 — Whisper, USD 0.006/minute.
const microsPerSecond = 100;
const responseSchema = z.object({
	usage: z.object({ type: z.literal("duration"), seconds: z.number().nonnegative() }),
	words: z.unknown(),
});
const wordSchema = z.object({
	word: z.string().trim().min(1), start: z.number().nonnegative(), end: z.number().positive(),
}).refine(({ start, end }) => end > start);
const wordsSchema = z.array(z.unknown()).min(1);

export class OpenAiWordAligner implements WordAligner {
	readonly provider = "openai" as const;
	readonly model = openAiTranscriptionModel;

	constructor(private readonly send: OpenAiTranscriptionTransport) {}

	estimate({ byteLength, durationSeconds }: AlignmentAudio) {
		if (byteLength > maxOpenAiTranscriptionBytes)
			throw new NarrationError("check-failed", "OpenAI accepts narration WAV files of up to 25 MB. Use local alignment for longer files.");
		return cost(Math.ceil(durationSeconds) * microsPerSecond);
	}

	async align({ audio }: AlignmentRequest, permit: Permit) {
		const duration = wavDurationSeconds(audio);
		const result = await this.send(permit, alignmentKey(this, alignmentAudioDigest(audio)), audio);
		if (result.kind !== "received") return result;
		const response = responseSchema.safeParse(result.body);
		if (!response.success) return { kind: "uncertain" as const };
		const { seconds } = response.data.usage;
		const usage = { cost: cost(Math.ceil(seconds * microsPerSecond)), units: { seconds } };
		const words = wordsSchema.safeParse(response.data.words);
		if (!words.success) return { kind: "refused-request" as const, usage };
		const captions: Caption[] = [];
		for (const item of words.data) {
			const parsed = wordSchema.safeParse(item);
			if (!parsed.success) continue;
			const { word, start, end } = parsed.data;
			if (!narrationWords(word).length || start >= duration || start * 1000 < (captions.at(-1)?.startMs ?? 0)) continue;
			captions.push({
				text: word, startMs: start * 1000, endMs: Math.min(duration, end) * 1000,
				timestampMs: null, confidence: null,
			});
		}
		const timing = captionWords(captions);
		return timing.length
			? { kind: "succeeded" as const, words: timing, usage }
			: { kind: "refused-request" as const, usage };
	}
}
