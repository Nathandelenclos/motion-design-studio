import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { speechSynthesizerContract } from "../application/ports/speech-synthesizer.contract.js";
import {
	narrationKey,
	type NarrationRequest,
} from "../application/ports/speech-synthesizer.js";
import {
	openAiSpeechFixture,
	usage,
} from "../../../test/fixtures/openai-realtime.js";

speechSynthesizerContract("OpenAI Realtime speech synthesizer", (mode) => {
	const fixture = openAiSpeechFixture({
		stopAfterStart: mode === "stall",
		responseMs: 2000,
	});
	return {
		synthesizer: fixture.synthesizer,
		attempts: () => fixture.starts.length,
	};
});

function invocation(
	fixture: ReturnType<typeof openAiSpeechFixture>,
	narration = "Read <this> literally.",
) {
	const request: NarrationRequest = {
		...fixture.synthesizer.voice,
		narration,
		format: "wav",
		take: 1,
	};
	const controller = new AbortController();
	const permit = {
		callId: randomUUID(),
		provider: "openai" as const,
		generationKey: narrationKey(fixture.synthesizer, request),
		signal: controller.signal,
		consume: vi
			.fn()
			.mockResolvedValueOnce(undefined)
			.mockRejectedValue(new Error()),
	};
	return { request, permit, controller };
}

describe("OpenAI Realtime narration", () => {
	it("quotes the dated reservation and rejects narrations over 2,000 UTF-8 bytes locally", () => {
		const fixture = openAiSpeechFixture();
		const { request } = invocation(fixture, "é".repeat(1000));
		expect(fixture.synthesizer.estimate(request)).toBe(158_720);
		expect(() =>
			fixture.synthesizer.estimate({
				...request,
				narration: `${request.narration}é`,
			}),
		).toThrow("2,000 UTF-8 bytes");
		expect(fixture.handshakes).toHaveLength(0);
	});

	it("updates the session before one verbatim out-of-band start and prices the matching terminal usage", async () => {
		const fixture = openAiSpeechFixture();
		const { request, permit } = invocation(fixture);
		const result = await fixture.synthesizer.synthesize(request, permit);
		const cap = 256 + 4 * Buffer.byteLength(request.narration);
		expect(fixture.handshakes).toHaveLength(1);
		expect(fixture.updates[0]).toMatchObject({
			type: "session.update",
			session: {
				type: "realtime",
				tools: [],
				tool_choice: "none",
				truncation: "disabled",
				output_modalities: ["audio"],
				max_output_tokens: cap,
				audio: {
					input: { turn_detection: null },
					output: {
						format: { type: "audio/pcm", rate: 24000 },
						voice: "marin",
					},
				},
				instructions: expect.stringMatching(/verbatim/i),
			},
		});
		expect(fixture.starts).toEqual([
			{
				type: "response.create",
				response: {
					conversation: "none",
					max_output_tokens: cap,
					input: [
						{
							type: "message",
							role: "user",
							content: [{ type: "input_text", text: request.narration }],
						},
					],
				},
			},
		]);
		expect(result).toMatchObject({
			kind: "succeeded",
			usage: { cost: 50, units: { inputTokens: 20, outputTokens: 4 } },
		});
		if (result.kind !== "succeeded") throw new Error("Missing test audio.");
		const wave = Buffer.from(result.audio);
		expect(wave.readUInt32LE(24)).toBe(24000);
		expect([...wave.subarray(44)]).toEqual([1, 0, 2, 0]);
		expect(fixture.closed).toBe(1);
	});

	it.each([
		["incomplete", usage, "refused-request"],
		["completed", undefined, "uncertain"],
	] as const)(
		"discards audio when a %s terminal response cannot produce a clip",
		async (status, receipt, kind) => {
			const fixture = openAiSpeechFixture({ status, receipt });
			const { request, permit } = invocation(fixture);
			const result = await fixture.synthesizer.synthesize(request, permit);
			expect(result.kind).toBe(kind);
			expect("audio" in result).toBe(false);
			expect("usage" in result).toBe(kind === "refused-request");
		},
	);

	it("ignores a repeated session acknowledgement after the one permitted start", async () => {
		const fixture = openAiSpeechFixture({ duplicateSessionUpdate: true });
		const { request, permit } = invocation(fixture);
		await expect(fixture.synthesizer.synthesize(request, permit)).resolves.toMatchObject({
			kind: "succeeded",
		});
		expect(fixture.starts).toHaveLength(1);
	});

	it("keeps the charge uncertain when streamed audio has no matching audio usage", async () => {
		const fixture = openAiSpeechFixture({
			receipt: { ...usage, output_token_details: { text_tokens: 4, audio_tokens: 0 } },
		});
		const { request, permit } = invocation(fixture);
		await expect(fixture.synthesizer.synthesize(request, permit)).resolves.toEqual({
			kind: "uncertain",
		});
	});

	it("cannot synthesize with a refused permit or invalid model and voice", async () => {
		const fixture = openAiSpeechFixture();
		const { request, permit } = invocation(fixture);
		await expect(
			fixture.synthesizer.synthesize(
				{ ...request, voiceId: "unknown" },
				permit,
			),
		).resolves.toEqual({ kind: "refused-request" });
		await expect(
			fixture.synthesizer.synthesize({ ...request, model: "another" }, permit),
		).resolves.toEqual({ kind: "refused-request" });
		permit.consume.mockReset().mockRejectedValue(new Error());
		await expect(
			fixture.synthesizer.synthesize(request, permit),
		).resolves.toEqual({ kind: "refused-request" });
		expect(fixture.handshakes).toHaveLength(0);
	});

	it("uses one fixed probe with the same credential and permit after a failed handshake", async () => {
		const fixture = openAiSpeechFixture({
			handshakeFailure: true,
			probeStatus: 401,
		});
		const { request, permit } = invocation(fixture);
		await expect(
			fixture.synthesizer.synthesize(request, permit),
		).resolves.toEqual({ kind: "key-rejected" });
		expect(permit.consume).toHaveBeenCalledTimes(1);
		expect(fixture.fetch).toHaveBeenCalledExactlyOnceWith(
			"https://api.openai.com/v1/models/gpt-realtime-2.1-mini",
			expect.objectContaining({
				method: "GET",
				redirect: "error",
				signal: expect.any(AbortSignal),
				headers: fixture.handshakes[0].headers,
			}),
		);
		expect(fixture.starts).toHaveLength(0);
		expect(fixture.closed).toBe(1);
	});

	it("cancels the response and keeps delivery uncertain after a local abort", async () => {
		const fixture = openAiSpeechFixture({ stopAfterStart: true });
		const { request, permit, controller } = invocation(fixture);
		const pending = fixture.synthesizer.synthesize(request, permit);
		await fixture.started;
		controller.abort();
		await expect(pending).resolves.toEqual({ kind: "uncertain" });
		expect(fixture.cancels).toHaveLength(1);
		expect(fixture.closed).toBe(1);
	});

	it("avoids sending after a mismatched session update", async () => {
		const fixture = openAiSpeechFixture({ badSession: true });
		const { request, permit } = invocation(fixture);
		await expect(
			fixture.synthesizer.synthesize(request, permit),
		).resolves.toEqual({ kind: "refused-request" });
		expect(fixture.starts).toHaveLength(0);
	});

	it("releases a session cancelled before response.create", async () => {
		const fixture = openAiSpeechFixture({ stopBeforeStart: true });
		const { request, permit, controller } = invocation(fixture);
		const pending = fixture.synthesizer.synthesize(request, permit);
		await fixture.connected;
		controller.abort();
		await expect(pending).resolves.toEqual({ kind: "cancelled" });
		expect(fixture.starts).toHaveLength(0);
		expect(fixture.closed).toBe(1);
	});

	it.each([{ failStart: true }, { stopAfterAudio: true, responseMs: 15 }])(
		"leaves uncertain delivery after a failed start or response timeout",
		async (options) => {
			const fixture = openAiSpeechFixture(options);
			const { request, permit } = invocation(fixture);
			await expect(
				fixture.synthesizer.synthesize(request, permit),
			).resolves.toEqual({ kind: "uncertain" });
			expect(fixture.starts).toHaveLength(1);
			expect(fixture.closed).toBe(1);
		},
	);

	it.each([
		[200, undefined, "unreachable"],
		[403, undefined, "refused-request"],
		[404, undefined, "refused-request"],
		[429, "rate_limit_exceeded", "rate-limited"],
		[429, "insufficient_quota", "quota-exhausted"],
		[429, "unknown", "unreachable"],
	] as const)(
		"maps probe status %s and code %s to %s",
		async (probeStatus, probeCode, kind) => {
			const fixture = openAiSpeechFixture({
				handshakeFailure: true,
				probeStatus,
				probeCode,
			});
			const { request, permit } = invocation(fixture);
			await expect(
				fixture.synthesizer.synthesize(request, permit),
			).resolves.toEqual({ kind });
			expect(fixture.fetch).toHaveBeenCalledTimes(1);
			expect(fixture.starts).toHaveLength(0);
		},
	);

	it("aborts a pending model probe at the setup deadline", async () => {
		const fixture = openAiSpeechFixture({
			handshakeFailure: true,
			setupMs: 15,
		});
		let aborted = false;
		fixture.fetch.mockImplementation(
			async (_url, init) =>
				new Promise<never>((_, reject) => {
					init?.signal?.addEventListener(
						"abort",
						() => {
							aborted = true;
							reject(new Error("Aborted"));
						},
						{ once: true },
					);
				}),
		);
		const { request, permit } = invocation(fixture);
		await expect(
			fixture.synthesizer.synthesize(request, permit),
		).resolves.toEqual({ kind: "unreachable" });
		expect(aborted).toBe(true);
		expect(fixture.fetch).toHaveBeenCalledTimes(1);
	});

	it("discards PCM exceeding 2,400 decoded bytes per output token and keeps known usage", async () => {
		const cap = 256 + 4;
		const audio = Buffer.alloc(cap * 2400 + 2).toString("base64");
		const fixture = openAiSpeechFixture({ audio: [audio] });
		const { request, permit } = invocation(fixture, "a");
		await expect(
			fixture.synthesizer.synthesize(request, permit),
		).resolves.toMatchObject({
			kind: "refused-request",
			usage: { cost: 50 },
		});
	});

	it("settles invalid PCM but keeps inconsistent usage uncertain", async () => {
		const malformed = openAiSpeechFixture({ audio: ["AQ=="] });
		const invalid = invocation(malformed);
		await expect(
			malformed.synthesizer.synthesize(invalid.request, invalid.permit),
		).resolves.toMatchObject({
			kind: "refused-request",
			usage: { cost: 50 },
		});
		const unknown = openAiSpeechFixture({
			receipt: { ...usage, total_tokens: 26 },
		});
		const request = invocation(unknown);
		await expect(
			unknown.synthesizer.synthesize(request.request, request.permit),
		).resolves.toEqual({ kind: "uncertain" });
	});
});
