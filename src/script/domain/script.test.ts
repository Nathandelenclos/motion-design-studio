import { describe, expect, it } from "vitest";
import { createScript, sceneDurationSeconds } from "./script.js";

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

describe("script creation", () => {
  const scene = {
    id: "intro",
    narration: "",
    intent: "Introduce the project.",
    targetDurationSeconds: 3,
    visualNotes: "Fade in the title.",
  };

  it("keeps scenes in playback order", () => {
    const scenes = [scene, { ...scene, id: "outro" }];

    expect(createScript(scenes)).toEqual({ scenes });
  });

  it("rejects an empty script", () => {
    expect(() => createScript([])).toThrow("The script must contain at least one scene.");
  });

  it.each([
    {
      name: "invalid scene id",
      scenes: [scene, { ...scene, id: "Not valid" }],
      message: "id is invalid.",
    },
    {
      name: "duplicate scene id",
      scenes: [scene, { ...scene }],
      message: "id is duplicated.",
    },
    ...[0, -1, Number.NaN, Number.POSITIVE_INFINITY].map((targetDurationSeconds) => ({
      name: "invalid scene duration",
      scenes: [scene, { ...scene, id: "outro", targetDurationSeconds }],
      message: "targetDurationSeconds must be finite and positive.",
    })),
  ])("rejects $name at scene 2", ({ scenes, message }) => {
    expect(() => createScript(scenes)).toThrow(
      expect.objectContaining({ sceneNumber: 2, message }),
    );
  });
});
