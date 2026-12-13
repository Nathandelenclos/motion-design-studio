import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProjectHome } from "./project-home.js";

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
});
