import type { Caption } from "@remotion/captions";
import { z } from "zod";
import {
	maxOpenAiTranscriptionBytes, openAiTranscriptionModel,
	type OpenAiTranscriptionTransport, type Permit,
} from "../../providers/index.js";
import { cost } from "../../shared/index.js";
import { NarrationError } from "../application/narration-error.js";
import { alignmentAudioDigest, alignmentKey, type AlignmentAudio, type AlignmentRequest, type WordAligner } from "../application/ports/word-aligner.js";
import { captionWords } from "./whisper-captions.js";

// https://developers.openai.com/api/docs/models/whisper-1 — Whisper, USD 0.006/minute.
const microsPerSecond = 100;
const responseSchema = z.object({
	usage: z.object({ type: z.literal("duration"), seconds: z.number().nonnegative() }),
	words: z.unknown(),
});
const wordsSchema = z.array(z.object({
	word: z.string().min(1), start: z.number().nonnegative(), end: z.number().nonnegative(),
}));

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
		const result = await this.send(permit, alignmentKey(this, alignmentAudioDigest(audio)), audio);
		if (result.kind !== "received") return result;
		const response = responseSchema.safeParse(result.body);
		if (!response.success) return { kind: "uncertain" as const };
		const { seconds } = response.data.usage;
		const words = wordsSchema.safeParse(response.data.words);
		const captions: Caption[] = (words.data ?? []).map(({ word, start, end }) => ({
			text: word, startMs: start * 1000, endMs: end * 1000,
			timestampMs: null, confidence: null,
		}));
		return {
			kind: "succeeded" as const,
			words: captionWords(captions),
			usage: { cost: cost(Math.ceil(seconds * microsPerSecond)), units: { seconds } },
		};
	}
}
