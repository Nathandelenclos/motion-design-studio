import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Project, VideoStatus } from "../client.js";
import { ProjectHome } from "./index.js";

const video = {
  id: "landscape", title: "Landscape", format: { width: 1920, height: 1080 },
  fps: 30, durationInFrames: 150, codec: "h264",
} satisfies Project["videos"][number];

describe("Project Home", () => {
  it("shows video metadata and the next step from the reported pipeline status", () => {
    const status = new Map<string, VideoStatus | null>([
      ["landscape", { videoSlug: "landscape", script: "fresh", voice: "stale", music: "fresh",
        review: "fresh", render: "missing", nextStep: "voice" }],
      ["portrait", null],
    ]);
    const html = renderToStaticMarkup(createElement(ProjectHome, {
      project: { name: "Kitchen demo", videos: [video, { ...video, id: "portrait", title: "Portrait" }], errors: [] },
      status,
    }));
    expect(html).toContain("16:9 · 1920 × 1080 · 30 fps · 5 s");
    expect(html).toContain("Script ready");
    expect(html).toContain("Voice stale");
    expect(html).toContain("Render missing");
    expect(html).toContain("Suggested next steps");
    expect(html).toContain("Generate voice · Landscape");
    expect(html).toContain("Pipeline status unavailable");
    expect(html).toContain('aria-label="Open video Portrait"');
    expect(html.match(/role="status" aria-label="Pipeline status"/g)).toHaveLength(1);
    expect(html).toContain("Loaded status for 1 of 2 videos.");
  });

  it("shows the first three actionable suggestions in project order", () => {
    const videos = ["ready", "script", "music", "review", "render"].map((id) => ({ ...video, id, title: id }));
    const status = new Map<string, VideoStatus | null>();
    for (const nextStep of [null, "script", "music", "review", "render"] as const) {
      const videoSlug = nextStep ?? "ready";
      status.set(videoSlug, { videoSlug, script: "fresh", voice: "fresh", music: "fresh",
        review: "fresh", render: "fresh", nextStep });
    }
    const html = renderToStaticMarkup(createElement(ProjectHome, {
      project: { name: "Kitchen demo", videos, errors: [] }, status,
    }));
    const suggestions = html.slice(html.indexOf("Suggested next steps"), html.indexOf("</section>"));
    expect(suggestions).toMatch(/Review script · script.*Ask agent about music · music.*Review comments · review/);
    expect(suggestions).not.toContain("Open Render");
    expect(html).toContain("Next: Open Render");
    expect(html).toContain("All five reported stages are ready.");
  });

  it.each([
    [[], "Loading open comments…"],
    [[["landscape", null]], "Open comments unavailable."],
    [[["landscape", 0]], "No open comments."],
    [[["landscape", 2]], "2 open comments"],
  ] as const)("shows the comment summary state for %j", (entries, message) => {
    const html = renderToStaticMarkup(createElement(ProjectHome, {
      project: { name: "Kitchen demo", videos: [video], errors: [] },
      comments: new Map<string, number | null>(entries),
    }));
    expect(html).toContain("Waiting for you");
    expect(html).toContain(message);
    if (message === "No open comments.") expect(html).toContain('href="#video">Choose a video to review</a>');
    expect(html).toContain("Permission requests appear in the video’s Agent panel.");
  });

  it.each([undefined, null])("marks the comment count partial while another read is %s", (unavailable) => {
    const html = renderToStaticMarkup(createElement(ProjectHome, {
      project: { name: "Kitchen demo", videos: [video, { ...video, id: "portrait" }], errors: [] },
      comments: new Map(unavailable === null ? [["landscape", 1], ["portrait", null]] : [["landscape", 1]]),
      retryComments: () => undefined,
    }));
    expect(html).toContain("1 open comment (partial count)");
    expect(html).toContain('href="#video/landscape">Landscape · 1 open comment</a>');
    if (unavailable === null) expect(html).toContain("Retry comments");
  });

  it("keeps a valid video available beside a file-specific error", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectHome, {
        project: {
          name: "Kitchen demo",
          videos: [
            {
              id: "landscape",
              title: "Landscape",
              format: { width: 1920, height: 1080 },
              fps: 30,
              durationInFrames: 150,
              codec: "h264",
            },
          ],
          errors: [{ code: "invalid-video-json", path: "videos/invalid/video.json" }],
        },
      }),
    );
    expect(html).toContain('aria-label="Open video Landscape"');
    expect(html).toContain("videos/invalid/video.json");
    expect(html).toContain("The video file is not valid JSON.");
  });

  it("gives an empty project a way to ask its agent for a first video", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectHome, {
        project: { name: "Kitchen demo", videos: [], errors: [] },
      }),
    );
    expect(html).toContain("No videos yet");
    expect(html).toContain("Copy prompt");
    expect(html).not.toContain('aria-label="Pipeline status"');
  });

  it("gives the empty chooser a next step", () => {
    const html = renderToStaticMarkup(
      createElement(ProjectHome, {
        project: { name: "Kitchen demo", videos: [], errors: [] },
        chooser: true,
      }),
    );
    expect(html).toContain("Choose a video");
    expect(html).toContain("No videos yet");
    expect(html).toContain("Copy prompt");
  });

  it.each([false, true])("shows the errors when all videos are invalid (chooser: %s)", (chooser) => {
    const html = renderToStaticMarkup(
      createElement(ProjectHome, {
        project: {
          name: "Kitchen demo",
          videos: [],
          errors: [{ code: "invalid-video-json", path: "videos/invalid/video.json" }],
        },
        chooser,
      }),
    );
    expect(html).toContain("The video file is not valid JSON.");
    expect(html).not.toContain("No videos yet");
    expect(html).not.toContain("Copy prompt");
  });
});
