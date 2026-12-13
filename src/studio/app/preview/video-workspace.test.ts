import { Children, type ComponentProps, isValidElement } from "react";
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
  const workspace = VideoWorkspace({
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
  const panelBoundary = Children.toArray(workspace.props.children).find(
    (child) => isValidElement(child) && child.type === StudioErrorBoundary,
  );
  assert(isValidElement<ComponentProps<typeof StudioErrorBoundary>>(panelBoundary));
  const boundary = new StudioErrorBoundary(panelBoundary.props);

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
