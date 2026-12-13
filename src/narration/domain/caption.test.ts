import { expect, it } from "vitest";
import { captionsForScene, estimateWordTimings } from "./caption.js";

it("spaces script words evenly across the available duration", () => {
  expect(estimateWordTimings("One, two!", 2)).toEqual([
    { word: "One", startSeconds: 0, endSeconds: 1 },
    { word: "two", startSeconds: 1, endSeconds: 2 },
  ]);
});

it("starts a caption after a pause and places both cues on the video timeline", () => {
  expect(captionsForScene([
    { word: "One", startSeconds: 0.1, endSeconds: 0.5 },
    { word: "two", startSeconds: 0.5, endSeconds: 0.8 },
    { word: "three", startSeconds: 1.4, endSeconds: 1.8 },
  ], { startSeconds: 2, endSeconds: 3.8 })).toEqual([
    { text: "One two", startSeconds: 2.1, endSeconds: 2.8 },
    { text: "three", startSeconds: 3.4, endSeconds: 3.8 },
  ]);
});

it("keeps a caption inside the scene boundary on the video timeline", () => {
  expect(captionsForScene([
    { word: "Hello", startSeconds: 0, endSeconds: 0.2 },
  ], { startSeconds: 0.1, endSeconds: 0.3 })).toEqual([
    { text: "Hello", startSeconds: 0.1, endSeconds: 0.3 },
  ]);
});
