import { expect, it } from "vitest";
import { gainForLoudnessTarget, loudnessTargets } from "./loudness-target.js";

it.each([
  [-20, -12, 6],
  [-20, -3, 2],
  [-10, -5, -4],
  [null, 0, -1],
  [null, null, 0],
])("applies %s LUFS and %s dBTP as a gain of %s dB for YouTube", (loudnessLufs, truePeakDbtp, gain) => {
  expect(gainForLoudnessTarget({ loudnessLufs, truePeakDbtp }, loudnessTargets.youtube)).toBe(gain);
});
