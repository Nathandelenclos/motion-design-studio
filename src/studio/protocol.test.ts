import { describe, expect, it } from "vitest";
import { receiveMessage, studioMessage, previewMessage, waveformBins } from "./protocol.js";

describe("Preview message boundary", () => {
  const frame = {} as Window;
  const origin = "http://127.0.0.1:8002";
  const event = { origin, source: frame, data: { type: "frame", frame: 17 } };

  it("accepts a frame only from the preview window at the expected origin", () => {
    expect(receiveMessage(event, frame, origin, previewMessage)).toEqual(event.data);
    expect(
      receiveMessage({ ...event, origin: "http://127.0.0.1:8003" }, frame, origin, previewMessage),
    ).toBeUndefined();
    expect(
      receiveMessage({ ...event, source: {} as Window }, frame, origin, previewMessage),
    ).toBeUndefined();
    expect(
      receiveMessage(
        { ...event, data: { type: "frame", frame: -1 } },
        frame,
        origin,
        previewMessage,
      ),
    ).toBeUndefined();
    expect(
      receiveMessage(
        { ...event, data: { type: "command", name: "render" } },
        frame,
        origin,
        previewMessage,
      ),
    ).toBeUndefined();
  });

  it("validates playback messages before touching the player", () => {
    expect(studioMessage.safeParse({ type: "seek", frame: 8 }).success).toBe(true);
    expect(studioMessage.safeParse({ type: "seek", frame: 8, approval: "ignored" }).success).toBe(
      false,
    );
    expect(studioMessage.safeParse({ type: "rate", rate: Infinity }).success).toBe(false);
  });

  it("only accepts bounded waveform samples from the preview", () => {
    const data = { type: "waveform", clip: 0, peaks: [0, 0.5, 1] };
    expect(receiveMessage({ ...event, data }, frame, origin, previewMessage)).toEqual(data);
    for (const peaks of [[1.1], [NaN], Array(waveformBins + 1).fill(0.5), []]) {
      expect(previewMessage.safeParse({ ...data, peaks }).success).toBe(false);
    }
    expect(previewMessage.safeParse({ ...data, clip: -1 }).success).toBe(false);
  });

  it("only loads waveform sources from the preview's local audio directories", () => {
    const load = {
      type: "load",
      width: 1920,
      height: 1080,
      fps: 30,
      durationInFrames: 30,
      scenes: [],
      tokens: {},
      sounds: {},
      frame: 0,
    };
    const parses = (path: string) =>
      studioMessage.safeParse({ ...load, audio: [{ path, duration: 30 }] }).success;
    expect(parses("library/music/track.wav")).toBe(true);
    expect(parses("videos/example/audio/narration-intro.wav")).toBe(true);
    expect(parses("https://example.com/track.wav")).toBe(false);
    expect(parses("assets/track.wav")).toBe(false);
  });
});
