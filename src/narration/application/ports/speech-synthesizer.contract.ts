import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Permit } from "../../../providers/index.js";
import { readGenerationKey } from "../../../shared/index.js";
import { wavDurationSeconds } from "../../domain/wav-duration.js";
import { narrationKey, type SpeechSynthesizer } from "./speech-synthesizer.js";

export function speechSynthesizerContract(
	name: string,
	setup: (mode?: "stall") => {
		synthesizer: SpeechSynthesizer;
		attempts: () => number;
		timesWords?: boolean;
	},
) {
	describe(name, () => {
		const request = (synthesizer: SpeechSynthesizer) => ({
			...synthesizer.voice,
			narration: "The sun rises.",
			format: "wav" as const,
			take: 1,
		});
		const permit = (
			synthesizer: SpeechSynthesizer,
			signal = new AbortController().signal,
		): Permit => ({
			callId: randomUUID(),
			provider: synthesizer.provider,
			generationKey: narrationKey(synthesizer, request(synthesizer)),
			signal,
			consume: vi
				.fn()
				.mockResolvedValueOnce(undefined)
				.mockRejectedValue(new Error()),
		});

		it("keys generation on speech inputs independently of clip placement", () => {
			const { synthesizer } = setup();
			const input = request(synthesizer);
			const key = narrationKey(synthesizer, input);
			const placed = { ...input, videoSlug: "renamed", sceneId: "another" };
			expect(narrationKey(synthesizer, placed)).toBe(key);
			for (const change of [
				{ narration: "Different words" },
				{ language: "fr" },
				{ model: "different-model" },
				{ voiceId: "another-voice" },
				{ settings: { delivery: "Calmly" } },
				{ take: 2 },
			]) {
				expect(narrationKey(synthesizer, { ...input, ...change })).not.toBe(
					key,
				);
			}
		});

		it("quotes the same upper bound without opening a session", () => {
			const { synthesizer, attempts } = setup();
			expect(synthesizer.estimate(request(synthesizer))).toBeGreaterThanOrEqual(
				0,
			);
			expect(synthesizer.estimate(request(synthesizer))).toEqual(
				synthesizer.estimate(request(synthesizer)),
			);
			expect(attempts()).toBe(0);
		});

		it("refuses a permit for another request", async () => {
			const { synthesizer, attempts } = setup();
			const foreign = {
				...permit(synthesizer),
				generationKey: readGenerationKey("a".repeat(64)),
			};
			expect(
				(await synthesizer.synthesize(request(synthesizer), foreign)).kind,
			).toBe("refused-request");
			expect(attempts()).toBe(0);
		});

		it("cancels before starting a session", async () => {
			const { synthesizer, attempts } = setup();
			const cancelled = permit(synthesizer, AbortSignal.abort());
			expect(
				(await synthesizer.synthesize(request(synthesizer), cancelled)).kind,
			).toBe("cancelled");
			expect(attempts()).toBe(0);
		});

		it("reports uncertainty after cancelling an in-flight generation", async () => {
			const { synthesizer, attempts } = setup("stall");
			const controller = new AbortController();
			const pending = synthesizer.synthesize(
				request(synthesizer),
				permit(synthesizer, controller.signal),
			);
			await vi.waitFor(() => expect(attempts()).toBe(1), { interval: 1 });
			controller.abort();
			await expect(pending).resolves.toEqual({ kind: "uncertain" });
		});

		it("returns playable WAV audio with reported usage and consumes the permit once", async () => {
			const { synthesizer, attempts } = setup();
			const input = request(synthesizer);
			const approval = permit(synthesizer);
			const result = await synthesizer.synthesize(input, approval);
			expect(result.kind).toBe("succeeded");
			if (result.kind !== "succeeded") return;
			expect(wavDurationSeconds(result.audio)).toBeGreaterThan(0);
			expect(result.usage.cost).toBeLessThanOrEqual(
				synthesizer.estimate(input),
			);
			expect((await synthesizer.synthesize(input, approval)).kind).toBe(
				"refused-request",
			);
			expect(attempts()).toBe(1);
		});

		it("returns timings for the narration in order, without overlaps or times outside the clip", async () => {
			const { synthesizer, timesWords } = setup();
			const result = await synthesizer.synthesize(
				request(synthesizer),
				permit(synthesizer),
			);
			expect(result.kind).toBe("succeeded");
			if (result.kind !== "succeeded") return;
			const timings = result.wordTimings ?? [];
			const duration = wavDurationSeconds(result.audio);
			expect(timings.map(({ word }) => word)).toEqual(
				timesWords ? ["The", "sun", "rises"] : [],
			);
			let previousEnd = 0;
			for (const { startSeconds, endSeconds } of timings) {
				expect(startSeconds).toBeGreaterThanOrEqual(previousEnd);
				expect(endSeconds).toBeGreaterThan(startSeconds);
				expect(endSeconds).toBeLessThanOrEqual(duration);
				previousEnd = endSeconds;
			}
		});
	});
}
