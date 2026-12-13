import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Preview } from "../client.js";
import { Timeline } from "./index.js";

const preview = {
  video: { id: "demo", title: "Demo", fps: 30, codec: "h264", format: { width: 1920, height: 1080 }, durationInFrames: 60 },
  url: "http://localhost:3000/preview",
  scenes: [{ id: "intro", from: 0, duration: 60 }],
  audio: [],
  tokens: {},
  sounds: {},
} satisfies Preview;

function timeline(audio: Preview["audio"]) {
  return renderToStaticMarkup(createElement(Timeline, {
    preview: { ...preview, audio },
    frame: 0, ready: true, playing: false, seek: vi.fn(), waveforms: { 0: [1] }, musicDucking: 0,
  }));
}

it("shows the named effect and waveform on the sound effects track", () => {
  const markup = timeline([{
    track: "sound-effects", label: "card-settles", path: "library/sfx/click.wav", from: 30, duration: 15,
  }]);
  expect(markup).toContain("Sound effects");
  expect(markup).toContain('aria-label="Waveform for card-settles"');
  expect(markup).toContain("inset-inline-start:50%;inline-size:25%");
});

it("shows the empty track when the video has no sound effects", () => {
  expect(timeline([])).toContain("No timed cues");
});
