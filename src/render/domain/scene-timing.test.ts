import { expect, it } from "vitest";
import { endScene } from "./scene-timing.js";

it("keeps narration inside a scene that starts on a rounded frame", () => {
  expect(endScene({ seconds: 0.05, frame: 2 }, {
    seconds: 0.05, narration: "clip",
  }, 30)).toEqual({ seconds: 4 / 30, frame: 4 });
});

it("uses the exact number of frames for a clip ending on a frame boundary", () => {
  expect(endScene({ seconds: 0, frame: 0 }, {
    seconds: 8.3, narration: "clip",
  }, 30)).toEqual({ seconds: 8.3, frame: 249 });
});
