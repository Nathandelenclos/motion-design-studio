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

function timeline(
  audio: Preview["audio"],
  video = preview.video,
  staleSceneIds?: ReadonlySet<string>,
  narrationStatus?: Parameters<typeof Timeline>[0]["narrationStatus"],
) {
  return renderToStaticMarkup(createElement(Timeline, {
    preview: { ...preview, video, audio },
    frame: 0, ready: true, playing: false, seek: vi.fn(), comments: [], waveforms: { 0: [1] }, musicDucking: 0,
    staleSceneIds, narrationStatus,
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

it.each([
  { audio: [], range: "Frames 0–59" },
  {
    audio: [{ track: "narration", label: "intro", path: "intro.wav", from: 4, duration: 12 }],
    range: "Frames 4–15",
  },
] satisfies { audio: Preview["audio"]; range: string }[])("labels stale narration at $range without a waveform", ({ audio, range }) => {
  const markup = timeline(audio, preview.video, new Set(["intro"]));
  expect(markup).toContain(`aria-label="intro, ${range}, Stale"`);
  expect(markup.match(/>Stale</g)).toHaveLength(1);
  expect(markup).not.toContain('aria-label="Waveform for intro"');
  expect(markup).not.toContain("No narration clips");
});

it("keeps missing narration distinct from stale clips", () => {
  expect(timeline([], preview.video, new Set(["removed-scene"]))).toContain("No narration clips");
});

it.each([
  ["loading", "Loading narration status…"],
  ["error", "Could not read narration status."],
] as const)("shows %s in the narration lane while the script is unavailable", (status, message) => {
  const markup = timeline([], preview.video, undefined, status);
  expect(markup).toContain(`role="status">${message}`);
  expect(markup).not.toContain("No narration clips");
  expect(markup).toContain("No music beds");
  expect(markup).toContain("No timed cues");
});
