import { z } from "zod";
import type { Permit, SendTimedSpeechRequest } from "../../providers/index.js";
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
import { hasNarration } from "../domain/current-narration.js";
import {
	narrationWords,
	type TimingWarning,
	type WordTiming,
	wordTimingsFitClip,
} from "../domain/word-timing.js";

const model = "eleven_multilingual_v2";
// Keep long scenes out of the synchronous paid transport.
const maxCharacters = 2_000;
const roundingToleranceSeconds = 0.001;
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
	alignment: z.unknown().optional(),
});

function toWordTimings(
	alignment: unknown,
	text: string,
	duration: number,
): { wordTimings: readonly WordTiming[]; timingWarning?: TimingWarning } {
	const {
		characters,
		character_start_times_seconds: starts,
		character_end_times_seconds: ends,
	} = alignmentSchema.parse(alignment);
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
			ends[index] > duration + roundingToleranceSeconds
		)
			throw new Error("Invalid character alignment times.");
		for (let unit = 0; unit < character.length; unit++) offsets.push(index);
	}

	let adjusted = false;
	const wordTimings = narrationWords(text).map(({ segment: word, index }) => {
		const end = ends[offsets[index + word.length - 1]];
		if (end > duration) adjusted = true;
		return {
			word,
			startSeconds: starts[offsets[index]],
			endSeconds: Math.min(end, duration),
		};
	});
	if (!wordTimingsFitClip(wordTimings, duration, text))
		throw new Error("Invalid word timings.");
	return adjusted
		? { wordTimings, timingWarning: "adjusted" }
		: { wordTimings };
}

export class ElevenLabsSpeechSynthesizer implements SpeechSynthesizer {
	readonly provider = "elevenlabs";
	readonly requestVersion = "elevenlabs-timestamps-v1";
	readonly voice: Voice;

	constructor(
		voiceId: string,
		private readonly transport: SendTimedSpeechRequest,
	) {
		if (!allowedVoices.has(voiceId))
			throw new NarrationRequestError(
				"Choose a supported ElevenLabs Infinity voice ID.",
			);
		this.voice = { model, voiceId, language: "auto", settings: {} };
	}

	estimate(request: NarrationRequest) {
		let characters = 0;
		for (const _character of request.narration) {
			characters++;
			if (characters > maxCharacters) break;
		}
		if (characters > maxCharacters || !hasNarration(request.narration))
			throw new NarrationRequestError(
				"ElevenLabs narration must contain 1 to 2,000 characters per scene.",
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
			cost: estimate,
		};
		let audio: Buffer;
		let duration: number;
		let alignment: unknown;
		try {
			const response = responseSchema.parse(result.body);
			alignment = response.alignment;
			audio = Buffer.from(response.audio_base64, "base64");
			if (audio.toString("base64") !== response.audio_base64)
				return { kind: "refused-request", usage };
			duration = wavDurationSeconds(audio);
		} catch {
			return { kind: "refused-request", usage };
		}
		try {
			const timings = toWordTimings(alignment, request.narration, duration);
			return { kind: "succeeded", audio, usage, ...timings };
		} catch {
			return {
				kind: "succeeded",
				audio,
				usage,
				wordTimings: [],
				timingWarning: "unavailable",
			};
		}
	}
}
