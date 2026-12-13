import { describe, expect, it } from "vitest";
import { videoMetadata } from "./video-metadata.js";

describe("Video card metadata", () => {
  it.each([
    [1920, 1080, 150, "16:9", 5],
    [1080, 1920, 100, "9:16", 3.33],
    [1080, 1080, 1, "1:1", 0.03],
  ])("formats %i × %i with %i frames at 30 fps", (width, height, durationInFrames, aspect, seconds) => {
    expect(videoMetadata({ format: { width, height }, durationInFrames, fps: 30 })).toEqual({
      ratio: width / height,
      detail: `${aspect} · ${width} × ${height} · 30 fps · ${seconds} s`,
    });
  });
});
