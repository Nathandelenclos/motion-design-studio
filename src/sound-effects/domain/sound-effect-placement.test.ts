import { describe, expect, it } from "vitest";
import { placeSoundEffect } from "./sound-effect-placement.js";

const clip = { path: "library/sfx/click.wav", durationInFrames: 8 };
const scene = { id: "end", from: 30, durationInFrames: 10, cues: { land: 1 } };

describe("placing sound effects", () => {
  it("uses the absolute frame and clips playback at the end of the video", () => {
    expect(placeSoundEffect({ ...clip, frame: 38 }, [scene], 40)).toEqual({
      ...clip, startFrame: 38, durationInFrames: 2,
    });
  });

  it("places the cue on its scene frame", () => {
    expect(placeSoundEffect({ ...clip, sceneId: "end", cue: "land" }, [scene], 40))
      .toEqual({ ...clip, sceneId: "end", cue: "land", startFrame: 31 });
  });

  it("rejects a placement referring to a cue the scene does not declare", () => {
    expect(placeSoundEffect({ ...clip, sceneId: "end", cue: "click" }, [scene], 40)).toBeUndefined();
  });

  it("rejects a frame after the scene or in an unknown scene", () => {
    expect(placeSoundEffect({ ...clip, sceneId: "end", frame: 10 }, [scene], 40)).toBeUndefined();
    expect(placeSoundEffect({ ...clip, sceneId: "missing", frame: 0 }, [scene], 40)).toBeUndefined();
  });

});
