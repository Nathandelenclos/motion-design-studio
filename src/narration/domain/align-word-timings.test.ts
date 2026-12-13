import { describe, expect, it } from "vitest";
import { alignWordTimings } from "./align-word-timings.js";

describe("alignment to the narration", () => {
	it("retains the script's spelling and interpolates a substituted word between anchors", () => {
		const words = [
			{ word: "hello", startSeconds: 0.1, endSeconds: 0.3 },
			{ word: "wrong", startSeconds: 0.3, endSeconds: 0.6 },
			{ word: "world!", startSeconds: 0.6, endSeconds: 1.1 },
		];
		expect(alignWordTimings("Hello, bright world.", 1, words)).toEqual([
			{ word: "Hello", startSeconds: 0.1, endSeconds: 0.3 },
			{ word: "bright", startSeconds: 0.3, endSeconds: 0.6 },
			{ word: "world", startSeconds: 0.6, endSeconds: 1 },
		]);
	});

	it("rejects a transcript with too few words in common", () => {
		expect(alignWordTimings("A different line", 1, [
			{ word: "different", startSeconds: 0.2, endSeconds: 0.3 },
		])).toBeUndefined();
	});
});

it.each([
	["The big dog", [
		{ word: "the", startSeconds: 0, endSeconds: 0.5 },
		{ word: "dog", startSeconds: 0.5, endSeconds: 1 },
	], [
		{ word: "The", startSeconds: 0, endSeconds: 0.25 },
		{ word: "big", startSeconds: 0.25, endSeconds: 0.5 },
		{ word: "dog", startSeconds: 0.5, endSeconds: 1 },
	]],
	["The dog runs", [
		{ word: "the", startSeconds: 0, endSeconds: 0.5 },
		{ word: "dog", startSeconds: 0.5, endSeconds: 1.1 },
	], [
		{ word: "The", startSeconds: 0, endSeconds: 0.5 },
		{ word: "dog", startSeconds: 0.5, endSeconds: 0.75 },
		{ word: "runs", startSeconds: 0.75, endSeconds: 1 },
	]],
	["The dog runs", [
		{ word: "dog", startSeconds: 0, endSeconds: 0.5 },
		{ word: "runs", startSeconds: 0.5, endSeconds: 1 },
	], [
		{ word: "The", startSeconds: 0, endSeconds: 0.25 },
		{ word: "dog", startSeconds: 0.25, endSeconds: 0.5 },
		{ word: "runs", startSeconds: 0.5, endSeconds: 1 },
	]],
] as const)("gives missing words positive time in %s even without a gap", (script, transcript, expected) => {
	expect(alignWordTimings(script, 1, transcript)).toEqual(expected);
});
