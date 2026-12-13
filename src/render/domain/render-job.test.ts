import { describe, expect, it } from "vitest";
import { RenderQueue } from "./render-job.js";

describe("render queue state", () => {
  it("keeps a terminal result when a late outcome arrives", () => {
    const queue = new RenderQueue("launch", { queued: 1, recent: 1 });
    const target = "videos/intro/out/video.mp4";
    queue.enqueue(target);
    expect(queue.beginPublication("launch:1")).toBe(true);
    queue.finish("launch:1", { state: "complete", path: target });

    queue.finish("launch:1", { state: "canceled" });

    expect(queue.snapshot().recent).toEqual([{ id: "launch:1", target, state: "complete", path: target }]);
  });

  it("does not accept completion when cancellation has blocked publication", () => {
    const queue = new RenderQueue("launch", { queued: 0, recent: 1 });
    queue.enqueue("intro");
    queue.cancel("launch:1");
    expect(queue.beginPublication("launch:1")).toBe(false);
    queue.finish("launch:1", { state: "complete", path: "intro" });
    expect(queue.snapshot().recent[0]).toMatchObject({ state: "failed", code: "render-failed" });
  });

  it("reserves immediately when the waiting limit is zero", () => {
    const queue = new RenderQueue("launch", { queued: 0, recent: 1 });
    expect(queue.enqueue("intro")).toMatchObject({ ok: true, reserved: { target: "intro" } });
    expect(queue.snapshot().queued).toEqual([]);
    expect(queue.enqueue("demo")).toEqual({ ok: false, reason: "queue-full" });
    queue.finish("launch:1", { state: "canceled" });
    expect(queue.enqueue("demo")).toMatchObject({ ok: true, reserved: { target: "demo" } });
  });

  it("reuses waiting capacity after cancellation and reserves the next job on settlement", () => {
    const queue = new RenderQueue("launch", { queued: 1, recent: 1 });
    queue.enqueue("intro");
    queue.enqueue("demo");
    expect(queue.enqueue("credits")).toEqual({ ok: false, reason: "queue-full" });
    expect(queue.cancel("launch:2")).toBe("canceled");
    expect(queue.enqueue("demo")).toEqual({ ok: true, id: "launch:3" });

    expect(queue.finish("launch:1", { state: "canceled" })).toEqual({ id: "launch:3", target: "demo" });
    expect(queue.snapshot().rendering?.id).toBe("launch:3");
    expect(queue.snapshot().queued).toEqual([]);
  });
});
