import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { assert, expect, it, vi } from "vitest";
import { studioClient, type Video } from "../client.js";
import { StudioErrorBoundary } from "../error-boundary.js";
import { VideoWorkspace } from "./video-workspace.js";

it("reports an unavailable agent when its panel crashes", () => {
  const video: Video = {
    id: "demo",
    title: "Demo",
    format: { width: 1920, height: 1080 },
    fps: 30,
    durationInFrames: 150,
    codec: "h264",
  };
  const onAgentStatus = vi.fn();
  const workspace = createElement(VideoWorkspace, {
    video,
    project: { name: "Demo project", videos: [video], errors: [] },
    revision: 0,
    commentsRevision: 0,
    drafts: new Map(),
    changeDraft: vi.fn(),
    client: studioClient("fixture"),
    onAgentStatus,
    onAgentFinished: vi.fn(),
  });
  const render = vi.spyOn(StudioErrorBoundary.prototype, "render");
  const html = renderToStaticMarkup(workspace);
  const boundary = render.mock.instances.find(
    (instance) => instance instanceof StudioErrorBoundary && instance.props.onError,
  );
  render.mockRestore();
  assert(boundary instanceof StudioErrorBoundary);

  expect(html).toContain('role="tab" aria-selected="true"');
  expect(html).toContain('role="tabpanel" aria-labelledby=');

  boundary.state = StudioErrorBoundary.getDerivedStateFromError();
  boundary.componentDidCatch();

  expect(renderToStaticMarkup(boundary.render())).toContain(
    '<p role="alert">Could not display the agent panel.</p>',
  );
  expect(onAgentStatus).toHaveBeenCalledExactlyOnceWith({
    videoId: "demo",
    label: "Agent unavailable",
  });
});
