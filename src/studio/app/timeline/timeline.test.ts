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

function timeline(audio: Preview["audio"], video = preview.video) {
  return renderToStaticMarkup(createElement(Timeline, {
    preview: { ...preview, video, audio },
    frame: 0, ready: true, playing: false, seek: vi.fn(), comments: [], waveforms: { 0: [1] }, musicDucking: 0,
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

it("keeps all five named lanes and places the seconds ruler on the frame axis", () => {
  const markup = timeline([], { ...preview.video, fps: 29.97, durationInFrames: 65 });
  expect([...markup.matchAll(/class="timeline-label"[^>]*>([^<]+)/g)].map(([, name]) => name))
    .toEqual(["Seconds", "Comments", "Scenes", "Narration", "Music", "Sound effects"]);
  expect(markup.match(/>\d+s</g)).toEqual([">0s<", ">1s<", ">2s<"]);
  expect(markup).toContain(`inset-inline-start:${(29.97 / 65) * 100}%`);
  expect(markup).not.toContain('data-end="true"');
  expect(markup).toContain("No comments yet");
});

it("aligns a whole-second endpoint label inside the axis", () => {
  expect(timeline([])).toContain('data-end="true" style="inset-inline-start:100%"><span>2s</span>');
});

it("uses fewer ruler ticks for long videos", () => {
  const markup = timeline([], { ...preview.video, durationInFrames: 180_000 });
  const ticks = markup.match(/>\d+s</g);
  expect(ticks).toHaveLength(60);
  expect(ticks?.slice(0, 3)).toEqual([">0s<", ">100s<", ">200s<"]);
});
