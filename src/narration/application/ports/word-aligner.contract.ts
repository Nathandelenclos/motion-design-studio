import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { oneSecondWav } from "../../../../test/fixtures/fake-speech-synthesizer.js";
import { alignWordTimings } from "../../domain/align-word-timings.js";
import { wordTimingsFitClip } from "../../domain/word-timing.js";
import type { Permit } from "../../../providers/index.js";
import { alignmentAudioDigest, alignmentKey, type WordAligner } from "./word-aligner.js";

const audio = oneSecondWav();
export const alignmentRequest = { audio, byteLength: audio.byteLength, durationSeconds: 1 };

export function alignmentPermit(aligner: WordAligner, signal = new AbortController().signal) {
	return {
		provider: aligner.provider,
		callId: randomUUID(),
		generationKey: alignmentKey(aligner, alignmentAudioDigest(audio)),
		signal,
		consume: vi.fn(async () => {}),
	} satisfies Permit;
}

export function wordAlignerContract(make: () => { aligner: WordAligner; contacted: () => boolean }) {
	describe("word alignment port", () => {
		it("quotes without consulting the transcriber", () => {
			const { aligner, contacted } = make();
			expect(aligner.estimate(alignmentRequest)).toBeGreaterThanOrEqual(0);
			expect(contacted()).toBe(false);
		});

		it("returns the transcript's word spans with one permit", async () => {
			const { aligner } = make();
			const permit = alignmentPermit(aligner);
			const result = await aligner.align(alignmentRequest, permit);
			expect(result).toMatchObject({
				kind: "succeeded",
				words: [{ word: "hello", startSeconds: 0.1, endSeconds: 0.6 }],
			});
			if (result.kind !== "succeeded") throw new Error("Missing transcript.");
			const script = "Hello!";
			const timings = alignWordTimings(script, alignmentRequest.durationSeconds, result.words);
			expect(timings).toEqual([{ word: "Hello", startSeconds: 0.1, endSeconds: 0.6 }]);
			expect(wordTimingsFitClip(timings ?? [], alignmentRequest.durationSeconds, script)).toBe(true);
			expect(permit.consume).toHaveBeenCalledTimes(1);
		});

		it("refuses a permit for changed audio without contacting the transcriber", async () => {
			const { aligner, contacted } = make();
			const changed = new Uint8Array(audio);
			changed[44] ^= 1;
			await expect(aligner.align({ ...alignmentRequest, audio: changed }, alignmentPermit(aligner)))
				.resolves.toEqual({ kind: "refused-request" });
			expect(contacted()).toBe(false);
		});

		it("honors cancellation before calling the transcriber", async () => {
			const { aligner, contacted } = make();
			await expect(aligner.align(alignmentRequest, alignmentPermit(aligner, AbortSignal.abort())))
				.resolves.toEqual({ kind: "cancelled" });
			expect(contacted()).toBe(false);
		});
	});
}
