import { describe, expect, it } from "vitest";
import { waveformPeaks } from "./waveform.js";

describe("Timeline waveforms", () => {
  const audio = {
    length: 4,
    sampleRate: 4,
    numberOfChannels: 2,
    getChannelData: (channel: number) =>
      new Float32Array(channel ? [0, 0.75, 0, 0] : [0.25, 0, -0.5, 0]),
  };

  it("keeps the loudest sample across channels in each interval", () => {
    expect(waveformPeaks(audio, 1, 2)).toEqual([0.75, 0.5]);
  });

  it("follows the placement duration when the source ends early", () => {
    expect(waveformPeaks(audio, 2, 4)).toEqual([0.75, 0.5, 0, 0]);
  });

  it("shows only the part of the source played by a shorter placement", () => {
    expect(waveformPeaks(audio, 0.5, 2)).toEqual([0.25, 0.75]);
  });
});
