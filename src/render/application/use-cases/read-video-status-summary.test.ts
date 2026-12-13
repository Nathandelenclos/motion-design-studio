import { expect, it, vi } from "vitest";
import { pipelineStep } from "../../../project/index.js";
import { ReadVideoStatusSummaryUseCase } from "./read-video-status-summary.js";

it("summarizes the detailed status of the requested video", async () => {
  const input = { projectDirectory: "/project", videoSlug: "example" };
  const execute = vi.fn(async () => ({
    videoSlug: input.videoSlug,
    steps: [
      pipelineStep("script", "fresh", "The script passes validation."),
      pipelineStep("voice", "stale", "The scene's narration changed."),
      pipelineStep("music", "missing", "There is no music."),
      pipelineStep("review", "missing", "The video has not been reviewed."),
      pipelineStep("render", "missing", "The video has not been rendered."),
    ],
  }));
  const readSummary = new ReadVideoStatusSummaryUseCase({ execute });

  await expect(readSummary.execute(input)).resolves.toEqual({
    videoSlug: "example",
    script: "fresh",
    voice: "stale",
    music: "missing",
    review: "missing",
    render: "missing",
    nextStep: "voice",
  });
  expect(execute).toHaveBeenCalledExactlyOnceWith(input);
});
