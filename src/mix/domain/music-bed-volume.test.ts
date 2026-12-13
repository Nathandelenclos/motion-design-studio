import { describe, expect, it } from "vitest";
import { musicBedVolume } from "./music-bed-volume.js";

const bed = {
  startFrame: 10,
  endFrame: 31,
  fadeInFrames: 5,
  fadeOutFrames: 5,
  volume: 0.8,
};
const narration = [
  { startFrame: 12, durationInFrames: 7 },
  { startFrame: 16, durationInFrames: 6 },
];

describe("music bed volume", () => {
  it.each([
    [9, 0],
    [10, 0],
    [11, 0.16],
    [12, 0.08],
    [17, 0.2],
    [21, 0.2],
    [22, 0.8],
    [27, 0.48],
    [30, 0],
    [31, 0],
  ])("plays frame %s at volume %s with fading and narration", (frame, volume) => {
    expect(musicBedVolume(bed, frame, narration, 0.75)).toBeCloseTo(volume);
  });

  it("uses the quieter fade when the fades overlap", () => {
    expect(
      musicBedVolume({ ...bed, fadeInFrames: 20, fadeOutFrames: 20 }, 20, [], 0.75),
    ).toBeCloseTo(0.4);
  });

  it("keeps its declared volume without fades or narration", () => {
    expect(musicBedVolume({ ...bed, fadeInFrames: 0, fadeOutFrames: 0 }, 30, [], 0.75)).toBe(0.8);
  });
});
