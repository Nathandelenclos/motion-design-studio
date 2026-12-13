import { describe, expect, it } from "vitest";
import { RenderQueue } from "./render-job.js";

describe("render queue state", () => {
  it("keeps a terminal result when a late outcome arrives", () => {
    const queue = new RenderQueue("launch", { queued: 1, recent: 1 });
    const target = "videos/intro/out/video.mp4";
    queue.enqueue(target);
    queue.startNext();
    queue.finish("launch:1", { state: "complete", path: target });

    queue.finish("launch:1", { state: "canceled" });

    expect(queue.snapshot().recent).toEqual([{ id: "launch:1", target, state: "complete", path: target }]);
  });
});
