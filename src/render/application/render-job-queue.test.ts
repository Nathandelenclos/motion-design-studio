import { describe, expect, it, vi } from "vitest";
import type { RenderJobRenderer } from "./ports/render-job-renderer.js";
import { RenderJobQueue } from "./render-job-queue.js";

const projectDirectory = "/projects/demo";
const intro = "videos/intro/out/video.mp4";
const demo = "videos/demo/out/video.mp4";
const credits = "videos/credits/out/video.mp4";

function renderQueue(queued = 2, recent = 2, launchId = "launch-1") {
  const workers: Array<{ target: string; signal: AbortSignal; cleanup: PromiseWithResolvers<string> }> = [];
  const renderer: RenderJobRenderer = {
    render(input) {
      expect(input.projectDirectory).toBe(projectDirectory);
      const cleanup = Promise.withResolvers<string>();
      workers.push({ target: input.target, signal: input.signal, cleanup });
      return cleanup.promise;
    },
  };
  return { queue: new RenderJobQueue(projectDirectory, { renderer, id: () => launchId }, { queued, recent }), workers };
}

describe("render job queue", () => {
  it("starts distinct targets in FIFO order even when a render fails", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(intro);
    queue.enqueue(demo);
    queue.enqueue(credits);

    await vi.waitFor(() => expect(workers[0]?.target).toBe(intro));
    expect(queue.snapshot().queued.map(({ target }) => target)).toEqual([demo, credits]);
    workers[0].cleanup.resolve(intro);
    await vi.waitFor(() => expect(workers[1]?.target).toBe(demo));
    workers[1].cleanup.reject(new Error("worker failure"));
    await vi.waitFor(() => expect(workers[2]?.target).toBe(credits));
    workers[2].cleanup.resolve(credits);
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
  });

  it("holds the single rendering slot through worker cleanup", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(intro);
    queue.enqueue(demo);

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(workers.map(({ target }) => target)).toEqual([intro]);

    workers[0].cleanup.resolve(intro);
    await vi.waitFor(() => expect(workers[1]?.target).toBe(demo));
    workers[1].cleanup.resolve(demo);
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
  });

  it("retains a failed result without the worker diagnostic", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(intro);
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    workers[0].cleanup.reject(new Error("private worker diagnostic"));

    await vi.waitFor(() => expect(queue.snapshot().recent).toEqual([
      { id: "launch-1:1", target: intro, state: "failed" },
    ]));
  });

  it("retains the path of a completed render", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(intro);
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    workers[0].cleanup.resolve(intro);

    await vi.waitFor(() => expect(queue.snapshot().recent).toEqual([
      { id: "launch-1:1", target: intro, state: "complete", path: intro },
    ]));
  });

  it("rejects repeat starts while the same target is rendering or queued", () => {
    const { queue } = renderQueue();
    const first = queue.enqueue(intro);
    const second = queue.enqueue(demo);
    expect(queue.enqueue(intro)).toEqual({ ok: false, reason: "duplicate-target" });
    expect(queue.enqueue(demo)).toEqual({ ok: false, reason: "duplicate-target" });
    expect(queue.snapshot().rendering?.id).toBe(first.ok && first.id);
    expect(queue.snapshot().queued.map(({ id }) => id)).toEqual([second.ok && second.id]);
  });

  it("accepts a repeat start after the previous render of that target completes", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(intro);
    queue.enqueue(demo);

    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].cleanup.resolve(intro);
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(queue.enqueue(intro)).toMatchObject({ ok: true });

    workers[1].cleanup.resolve(demo);
    await vi.waitFor(() => expect(workers).toHaveLength(3));
    workers[2].cleanup.resolve(intro);
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
  });

  it("bounds queued jobs independently of recent results", async () => {
    const { queue, workers } = renderQueue(1, 1);
    queue.enqueue(intro);
    queue.enqueue(demo);
    expect(queue.enqueue(credits)).toEqual({ ok: false, reason: "queue-full" });

    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].cleanup.resolve(intro);
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(queue.enqueue(credits)).toMatchObject({ ok: true });

    workers[1].cleanup.resolve(demo);
    await vi.waitFor(() => expect(workers).toHaveLength(3));
    expect(queue.snapshot().rendering?.target).toBe(credits);
    workers[2].cleanup.resolve(credits);
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
  });

  it("evicts the oldest result when recent results reach their limit", async () => {
    const { queue, workers } = renderQueue(2, 1);
    queue.enqueue(intro);
    queue.enqueue(demo);

    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].cleanup.resolve(intro);
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(queue.snapshot().recent.map(({ target }) => target)).toEqual([intro]);

    workers[1].cleanup.resolve(demo);
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
    expect(queue.snapshot().recent.map(({ target }) => target)).toEqual([demo]);
  });

  it("closes admission, drops queued jobs and waits for cancellation cleanup on shutdown", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(intro);
    queue.enqueue(demo);
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    const stopped = vi.fn();
    const shutdown = queue.shutdown().then(stopped);
    expect(queue.enqueue(credits)).toEqual({ ok: false, reason: "queue-closed" });
    expect(queue.snapshot().queued).toEqual([]);
    expect(workers[0].signal.aborted).toBe(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stopped).not.toHaveBeenCalled();
    expect(queue.snapshot().rendering?.target).toBe(intro);

    workers[0].cleanup.reject(workers[0].signal.reason);
    await shutdown;
    expect(stopped).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(1);
    expect(queue.snapshot().rendering).toBeNull();
    expect(queue.snapshot().recent).toEqual([{ id: "launch-1:1", target: intro, state: "canceled" }]);
  });

  it("keeps the published path when shutdown races a successful render", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(intro);
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    workers[0].cleanup.resolve(intro);
    await queue.shutdown();

    expect(queue.snapshot().recent).toEqual([{ id: "launch-1:1", target: intro, state: "complete", path: intro }]);
  });

  it("keeps a renderer failure when shutdown races publication", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(intro);
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    const shutdown = queue.shutdown();
    workers[0].cleanup.reject(new Error("publication failed"));
    await shutdown;

    expect(queue.snapshot().recent).toEqual([{ id: "launch-1:1", target: intro, state: "failed" }]);
  });

  it("can render with no waiting space or retained results", async () => {
    const { queue, workers } = renderQueue(0, 0);
    expect(queue.enqueue(intro)).toMatchObject({ ok: true });
    expect(queue.enqueue(demo)).toEqual({ ok: false, reason: "queue-full" });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].cleanup.resolve(intro);
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
    expect(queue.snapshot().recent).toEqual([]);
  });

  it.each([-1, 0.5, Number.POSITIVE_INFINITY])("rejects an invalid queue limit %s", (limit) => {
    expect(() => renderQueue(limit, 1)).toThrow(RangeError);
    expect(() => renderQueue(1, limit)).toThrow(RangeError);
  });

  it("starts a new launch empty with fresh job IDs for the same project", async () => {
    const { queue, workers } = renderQueue();
    const first = queue.enqueue(intro);
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].cleanup.resolve(intro);
    await vi.waitFor(() => expect(queue.snapshot().recent).toHaveLength(1));
    await queue.shutdown();

    const restart = renderQueue(2, 2, "launch-2");
    expect(restart.queue.snapshot()).toEqual({ rendering: null, queued: [], recent: [] });
    expect(restart.queue.enqueue(intro)).toEqual({ ok: true, id: "launch-2:1" });
    expect(first).toEqual({ ok: true, id: "launch-1:1" });
    await restart.queue.shutdown();
    expect(restart.workers).toHaveLength(0);
  });
});
