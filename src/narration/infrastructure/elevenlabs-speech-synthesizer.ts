import { z } from "zod";
import type { ElevenLabsTransport, Permit } from "../../providers/index.js";
import { cost } from "../../shared/index.js";
import {
	narrationKey,
	type NarrationRequest,
	NarrationRequestError,
	type SpeechSynthesizer,
	type Synthesis,
	type Voice,
} from "../application/ports/speech-synthesizer.js";
import { wavDurationSeconds } from "../domain/wav-duration.js";
import { type WordTiming, wordTimingsFitClip } from "../domain/word-timing.js";

const model = "eleven_multilingual_v2";
const maxCharacters = 10_000;
// ElevenAPI list price, 2026-12-13: https://elevenlabs.io/pricing/api
const microsPerCharacter = 80;
// Published Infinity voices have no community-voice rate multiplier.
const allowedVoices = new Set([
	"6WwXjDDEMyNmFG95zycZ", // Eldrin
	"OZ0L6eISlOejga3XjDFt", // Talia
	"WQP7cQUF5aAS6Axh5yaa", // Elara
]);
const alignmentSchema = z.object({
	characters: z.array(z.string().regex(/^[\s\S]$/u)).max(maxCharacters),
	character_start_times_seconds: z
		.array(z.number().nonnegative())
		.max(maxCharacters),
	character_end_times_seconds: z
		.array(z.number().nonnegative())
		.max(maxCharacters),
});
const responseSchema = z.object({
	audio_base64: z.string().min(1),
	alignment: alignmentSchema,
});
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

function toWordTimings(
	alignment: z.infer<typeof alignmentSchema>,
	text: string,
	duration: number,
): readonly WordTiming[] {
	const {
		characters,
		character_start_times_seconds: starts,
		character_end_times_seconds: ends,
	} = alignment;
	if (
		characters.join("") !== text ||
		characters.length !== starts.length ||
		starts.length !== ends.length
	)
		throw new Error("Invalid character alignment.");

	const offsets: number[] = [];
	for (const [index, character] of characters.entries()) {
		if (
			starts[index] < (starts[index - 1] ?? 0) ||
			ends[index] < starts[index] ||
			ends[index] < (ends[index - 1] ?? 0) ||
			ends[index] > duration
		)
			throw new Error("Invalid character alignment times.");
		for (let unit = 0; unit < character.length; unit++) offsets.push(index);
	}

	const timings: WordTiming[] = [];
	for (const { segment: word, index, isWordLike } of segmenter.segment(text)) {
		if (isWordLike)
			timings.push({
				word,
				startSeconds: starts[offsets[index]],
				endSeconds: ends[offsets[index + word.length - 1]],
			});
	}
	if (!wordTimingsFitClip(timings, duration))
		throw new Error("Invalid word timings.");
	return timings;
}

export class ElevenLabsSpeechSynthesizer implements SpeechSynthesizer {
	readonly provider = "elevenlabs";
	readonly requestVersion = "elevenlabs-timestamps-v1";
	readonly voice: Voice;

	constructor(
		voiceId: string,
		private readonly transport: ElevenLabsTransport,
	) {
		if (!allowedVoices.has(voiceId))
			throw new NarrationRequestError(
				"Choose a supported ElevenLabs Infinity voice ID.",
			);
		this.voice = { model, voiceId, language: "auto", settings: {} };
	}

	estimate(request: NarrationRequest) {
		const characters = [...request.narration].length;
		if (characters > maxCharacters || !request.narration.trim())
			throw new NarrationRequestError(
				"ElevenLabs narration must contain 1 to 10,000 characters.",
			);
		if (
			request.model !== model ||
			request.voiceId !== this.voice.voiceId ||
			request.language !== "auto" ||
			Object.keys(request.settings).length ||
			request.format !== "wav" ||
			!Number.isSafeInteger(request.take) ||
			request.take < 1
		)
			throw new NarrationRequestError(
				"Unsupported ElevenLabs narration settings.",
			);
		return cost(characters * microsPerCharacter);
	}

	async synthesize(
		request: NarrationRequest,
		permit: Permit,
	): Promise<Synthesis> {
		let estimate: ReturnType<SpeechSynthesizer["estimate"]>;
		try {
			estimate = this.estimate(request);
		} catch {
			return { kind: "refused-request" };
		}
		const result = await this.transport(permit, narrationKey(this, request), {
			voiceId: request.voiceId,
			text: request.narration,
			model,
		});
		if (result.kind !== "received") return result;

		const usage = {
			units: {
				characters: estimate / microsPerCharacter,
				credits: result.credits,
			},
			// Keep the full list-price exposure if the credit receipt exceeds the quote.
			cost: cost(Math.max(estimate, result.credits * microsPerCharacter)),
		};
		if (usage.cost > estimate) return { kind: "refused-request", usage };
		try {
			const { audio_base64, alignment } = responseSchema.parse(result.body);
			const audio = Buffer.from(audio_base64, "base64");
			if (audio.toString("base64") !== audio_base64)
				return { kind: "refused-request", usage };
			const duration = wavDurationSeconds(audio);
			const wordTimings = toWordTimings(alignment, request.narration, duration);
			return { kind: "succeeded", audio, usage, wordTimings };
		} catch {
			return { kind: "refused-request", usage };
		}
	}
}
