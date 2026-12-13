import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
	elevenLabsSpeechFixture,
	elevenLabsWaveBase64,
} from "../../../test/fixtures/elevenlabs.js";
import type { Permit } from "../../providers/index.js";
import { speechSynthesizerContract } from "../application/ports/speech-synthesizer.contract.js";
import {
	narrationKey,
	type NarrationRequest,
} from "../application/ports/speech-synthesizer.js";

const eldrin = "6WwXjDDEMyNmFG95zycZ";
const text = "Hello, world!";
function alignmentFor(narration: string) {
	const characters = [...narration];
	return {
		characters,
		character_start_times_seconds: characters.map((_, index) => index / 32),
		character_end_times_seconds: characters.map((_, index) => (index + 1) / 32),
	};
}
const alignment = alignmentFor(text);
const payload = {
	audio_base64: elevenLabsWaveBase64(),
	alignment,
	normalized_alignment: null,
};

function reply(body: unknown = payload, credits = "11") {
	return Response.json(body, { headers: { "character-cost": credits } });
}

function setup(fake: typeof fetch = async () => reply()) {
	const fixture = elevenLabsSpeechFixture(fake);
	const synthesizer = fixture.open(eldrin);
	const input: NarrationRequest = {
		...synthesizer.voice,
		narration: text,
		format: "wav",
		take: 1,
	};
	const permit = (request = input): Permit => ({
		provider: "elevenlabs",
		callId: randomUUID(),
		generationKey: narrationKey(synthesizer, request),
		signal: new AbortController().signal,
		consume: vi
			.fn()
			.mockResolvedValueOnce(undefined)
			.mockRejectedValue(new Error()),
	});
	return { ...fixture, synthesizer, input, permit };
}

speechSynthesizerContract("ElevenLabs speech synthesizer contract", (mode) => {
	const { synthesizer, fetcher } = setup(async (_url, init) => {
		if (mode === "stall") {
			return new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => reject(new Error()), {
					once: true,
				});
			});
		}
		const request = JSON.parse(String(init?.body));
		return reply({ ...payload, alignment: alignmentFor(request.text) });
	});
	return {
		synthesizer,
		attempts: () => fetcher.mock.calls.length,
		timesWords: true,
	};
});

describe("ElevenLabs narration", () => {
	it("requests WAV from the fixed endpoint and returns original word timings", async () => {
		const { synthesizer, input, permit, fetcher, canary } = setup();
		const result = await synthesizer.synthesize(input, permit());
		expect(result).toMatchObject({
			kind: "succeeded",
			usage: { units: { characters: 13, credits: 11 }, cost: 1040 },
			wordTimings: [
				{ word: "Hello", startSeconds: 0, endSeconds: 5 / 32 },
				{ word: "world", startSeconds: 7 / 32, endSeconds: 12 / 32 },
			],
		});
		expect(fetcher).toHaveBeenCalledExactlyOnceWith(
			`https://api.elevenlabs.io/v1/text-to-speech/${eldrin}/with-timestamps?output_format=wav_24000`,
			expect.objectContaining({ method: "POST", redirect: "error" }),
		);
		const [, options] = fetcher.mock.calls[0];
		expect(new Headers(options?.headers).get("xi-api-key") === canary).toBe(
			true,
		);
		expect(JSON.parse(String(options?.body))).toEqual({
			text,
			model_id: "eleven_multilingual_v2",
		});
		expect(JSON.stringify(result).includes(canary)).toBe(false);
	});

	it("quotes the published rate up to the command's limit", () => {
		const { synthesizer, input, key, fetcher } = setup();
		expect(
			synthesizer.estimate({ ...input, narration: "é".repeat(2_000) }),
		).toBe(160_000);
		expect(() =>
			synthesizer.estimate({ ...input, narration: "é".repeat(2_001) }),
		).toThrow();
		expect(key).not.toHaveBeenCalled();
		expect(fetcher).not.toHaveBeenCalled();
	});

	it("keeps Unicode character offsets aligned with the spoken words", async () => {
		const narration = "Hi 🌞 café";
		const { synthesizer, input, permit } = setup(async () =>
			reply({ ...payload, alignment: alignmentFor(narration) }, "9"),
		);
		const request = { ...input, narration };
		await expect(
			synthesizer.synthesize(request, permit(request)),
		).resolves.toMatchObject({
			kind: "succeeded",
			wordTimings: [
				{ word: "Hi", startSeconds: 0, endSeconds: 2 / 32 },
				{ word: "café", startSeconds: 5 / 32, endSeconds: 9 / 32 },
			],
		});
	});

	it("rejects an invalid voice path before consuming the permit or reading the key", async () => {
		const { transport, permit, key, fetcher } = setup();
		const approval = permit();
		await expect(
			transport(approval, approval.generationKey, {
				voiceId: "../other",
				text,
				model: "eleven_multilingual_v2",
			}),
		).resolves.toEqual({ kind: "refused-request" });
		expect(approval.consume).not.toHaveBeenCalled();
		expect(key).not.toHaveBeenCalled();
		expect(fetcher).not.toHaveBeenCalled();
	});

	it("rejects a voice outside the fixed tariff selection before reading the credential", async () => {
		const { synthesizer, input, permit, key, fetcher } = setup();
		const invalid = { ...input, voiceId: "anotherVoiceOutside1" };
		await expect(
			synthesizer.synthesize(invalid, permit(invalid)),
		).resolves.toEqual({
			kind: "refused-request",
		});
		expect(key).not.toHaveBeenCalled();
		expect(fetcher).not.toHaveBeenCalled();
	});

	it.each([
		{ ...alignment, characters: [..."Other words!"] },
		{ ...alignment, character_start_times_seconds: [0] },
		{ ...alignment, character_end_times_seconds: [...text].map(() => 2) },
		{
			...alignment,
			character_end_times_seconds: [...text].map((_, index) =>
				index >= 4 && index <= 6 ? 8 / 32 : (index + 1) / 32,
			),
		},
		null,
	])(
		"keeps the paid audio and warns when the timing data is unusable",
		async (alignment) => {
			const { synthesizer, input, permit } = setup(async () =>
				reply({ ...payload, alignment }),
			);
			await expect(
				synthesizer.synthesize(input, permit()),
			).resolves.toMatchObject({
				kind: "succeeded",
				wordTimings: [],
				timingWarning: "unavailable",
				usage: { cost: 1040 },
			});
		},
	);

	it("records when the final word is clamped for sub-millisecond rounding", async () => {
		const { synthesizer, input, permit } = setup(async () =>
			reply(
				{
					...payload,
					alignment: {
						characters: ["H", "i"],
						character_start_times_seconds: [0, 0.5],
						character_end_times_seconds: [0.5, 1.0005],
					},
				},
				"2",
			),
		);
		const request = { ...input, narration: "Hi" };
		await expect(
			synthesizer.synthesize(request, permit(request)),
		).resolves.toMatchObject({
			kind: "succeeded",
			timingWarning: "adjusted",
			wordTimings: [{ word: "Hi", startSeconds: 0, endSeconds: 1 }],
		});
	});

	it("preserves uncertainty if the provider sends no valid usage receipt", async () => {
		const { synthesizer, input, permit } = setup(async () =>
			reply(payload, "invalid"),
		);
		await expect(synthesizer.synthesize(input, permit())).resolves.toEqual({
			kind: "uncertain",
		});
	});

	it("retains the audio and records credits independently of the USD charge", async () => {
		const { synthesizer, input, permit } = setup(async () =>
			reply(payload, "14"),
		);
		await expect(
			synthesizer.synthesize(input, permit()),
		).resolves.toMatchObject({
			kind: "succeeded",
			usage: { units: { credits: 14 }, cost: 1040 },
		});
	});

	it("retries documented rate-limit rejections under the same permit", async () => {
		let attempts = 0;
		const { synthesizer, input, permit, fetcher } = setup(async () => {
			if (attempts++ === 0) {
				return Response.json(
					{ detail: { code: "rate_limit_exceeded" } },
					{
						status: 429,
						headers: { "retry-after": "0" },
					},
				);
			}
			return reply();
		});
		const approval = permit();
		await expect(
			synthesizer.synthesize(input, approval),
		).resolves.toMatchObject({ kind: "succeeded" });
		expect(approval.consume).toHaveBeenCalledTimes(1);
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it("returns a known rate-limit failure after the retry budget is exhausted", async () => {
		const { synthesizer, input, permit, fetcher } = setup(async () =>
			Response.json(
				{ detail: { code: "rate_limit_exceeded" } },
				{
					status: 429,
					headers: { "retry-after": "0" },
				},
			),
		);
		await expect(synthesizer.synthesize(input, permit())).resolves.toEqual({
			kind: "rate-limited",
		});
		expect(fetcher).toHaveBeenCalledTimes(3);
	});

	it.each([
		[401, "invalid_api_key", "key-rejected"],
		[400, "quota_exceeded", "quota-exhausted"],
		[400, "invalid_parameters", "refused-request"],
		[400, "unsupported_model", "refused-request"],
		[429, "concurrent_limit_exceeded", "rate-limited"],
		[429, "daily_generation_limit_reached", "rate-limited"],
	])(
		"returns only the safe failure kind for HTTP %s with %s",
		async (status, code, kind) => {
			const { synthesizer, input, permit, fetcher, canary } = setup();
			fetcher.mockResolvedValueOnce(
				Response.json({ detail: { code, message: canary } }, { status }),
			);
			await expect(synthesizer.synthesize(input, permit())).resolves.toEqual({
				kind,
			});
			expect(fetcher).toHaveBeenCalledTimes(1);
		},
	);

	it.each([302, 500, 429])(
		"keeps an uncertain claim after HTTP %s without retrying",
		async (status) => {
			const { synthesizer, input, permit, fetcher, canary } = setup();
			fetcher.mockResolvedValueOnce(
				new Response(canary, {
					status,
					headers: { location: "https://example.invalid" },
				}),
			);
			const result = await synthesizer.synthesize(input, permit());
			expect(result).toEqual({ kind: "uncertain" });
			expect(JSON.stringify(result).includes(canary)).toBe(false);
			expect(fetcher).toHaveBeenCalledTimes(1);
		},
	);
});
