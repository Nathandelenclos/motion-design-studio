import { expect, it } from "vitest";
import { captionsForScene, estimateWordTimings } from "./caption.js";

it("spaces script words evenly across the available duration", () => {
  expect(estimateWordTimings("One, two!", 2)).toEqual([
    { word: "One", startSeconds: 0, endSeconds: 1 },
    { word: "two", startSeconds: 1, endSeconds: 2 },
  ]);
});

it("starts a caption after a pause and places both cues on the video timeline", () => {
  expect(captionsForScene("One two three", [
    { word: "One", startSeconds: 0.1, endSeconds: 0.5 },
    { word: "two", startSeconds: 0.5, endSeconds: 0.8 },
    { word: "three", startSeconds: 1.4, endSeconds: 1.8 },
  ], { startSeconds: 2, endSeconds: 3.8 })).toEqual([
    { text: "One two", startSeconds: 2.1, endSeconds: 2.8 },
    { text: "three", startSeconds: 3.4, endSeconds: 3.8 },
  ]);
});

it("keeps a caption inside the scene boundary on the video timeline", () => {
  expect(captionsForScene("Hello", [
    { word: "Hello", startSeconds: 0, endSeconds: 0.2 },
  ], { startSeconds: 0.1, endSeconds: 0.3 })).toEqual([
    { text: "Hello", startSeconds: 0.1, endSeconds: 0.3 },
  ]);
});

it("preserves punctuation and symbols from the narration", () => {
  const narration = "50% to $3M, -2.5";
  const timings = estimateWordTimings(narration, 2);
  expect(captionsForScene(narration, timings, { startSeconds: 0, endSeconds: 2 })).toEqual([
    { text: narration, startSeconds: 0, endSeconds: 2 },
  ]);
});

it("retains leading and trailing punctuation across a cue break", () => {
  expect(captionsForScene("Pay 50%,\n then $3M.", [
    { word: "Pay", startSeconds: 0, endSeconds: 0.2 },
    { word: "50", startSeconds: 0.2, endSeconds: 0.4 },
    { word: "then", startSeconds: 1, endSeconds: 1.2 },
    { word: "3M", startSeconds: 1.2, endSeconds: 1.4 },
  ], { startSeconds: 0, endSeconds: 2 }).map(({ text }) => text)).toEqual([
    "Pay 50%,", "then $3M.",
  ]);
});

it("retains CJK text without inserting spaces", () => {
  const narration = "你好世界！";
  expect(captionsForScene(narration, estimateWordTimings(narration, 1), {
    startSeconds: 0, endSeconds: 1,
  })[0].text).toBe(narration);
});
