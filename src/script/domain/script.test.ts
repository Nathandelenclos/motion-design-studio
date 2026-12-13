import { describe, expect, it } from "vitest";
import { sceneDurationSeconds } from "./script.js";

describe("scene timing", () => {
  const scene = { targetDurationSeconds: 3 };

  it("uses the scene target before a narration clip is available", () => {
    expect(sceneDurationSeconds(scene)).toBe(3);
  });

  it.each([1.25, 4.5])("uses a narration clip lasting %s seconds", (duration) => {
    expect(sceneDurationSeconds(scene, duration)).toBe(duration);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects an invalid narration clip duration of %s seconds",
    (duration) => {
      expect(() => sceneDurationSeconds(scene, duration)).toThrow(RangeError);
    },
  );
});
