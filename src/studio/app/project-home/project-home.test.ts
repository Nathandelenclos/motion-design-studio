import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProjectHome } from "./index.js";

describe("Project Home", () => {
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
