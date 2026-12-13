import { describe, expect, it, vi } from "vitest";
import type { RenderJobRenderer } from "./ports/render-job-renderer.js";
import { RenderJobQueue } from "./render-job-queue.js";

const projectDirectory = "/projects/demo";

function renderQueue(pending = 2, recent = 2) {
  const workers: Array<{ target: string; signal: AbortSignal; cleanup: PromiseWithResolvers<string> }> = [];
  const renderer: RenderJobRenderer = {
    render(input) {
      expect(input.projectDirectory).toBe(projectDirectory);
      const cleanup = Promise.withResolvers<string>();
      workers.push({ target: input.target, signal: input.signal, cleanup });
      return cleanup.promise;
    },
  };
  return { queue: new RenderJobQueue(projectDirectory, renderer, { pending, recent }), workers };
}

describe("render job queue", () => {
  it("starts distinct targets in FIFO order and holds the slot through cleanup", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue("intro");
    queue.enqueue("demo");
    queue.enqueue("credits");

    await vi.waitFor(() => expect(workers.map(({ target }) => target)).toEqual(["intro"]));
    expect(queue.snapshot().pending.map(({ target }) => target)).toEqual(["demo", "credits"]);
    workers[0].cleanup.resolve("videos/intro/out/video.mp4");
    await vi.waitFor(() => expect(workers.map(({ target }) => target)).toEqual(["intro", "demo"]));

    workers[1].cleanup.reject(new Error("private worker diagnostic"));
    await vi.waitFor(() => expect(workers.map(({ target }) => target)).toEqual(["intro", "demo", "credits"]));
    expect(queue.snapshot().recent).toEqual([
      expect.objectContaining({ state: "complete", path: "videos/intro/out/video.mp4" }),
      { id: expect.any(String), target: "demo", state: "failed" },
    ]);
    workers[2].cleanup.resolve("videos/credits/out/video.mp4");
    await vi.waitFor(() => expect(queue.snapshot().running).toBeNull());
  });

  it("rejects repeat starts while the same target is rendering or queued", async () => {
    const { queue, workers } = renderQueue();
    const first = queue.enqueue("intro");
    const second = queue.enqueue("demo");
    expect(queue.enqueue("intro")).toEqual({ ok: false, reason: "duplicate-target" });
    expect(queue.enqueue("demo")).toEqual({ ok: false, reason: "duplicate-target" });
    expect(queue.snapshot().running?.id).toBe(first.ok && first.id);
    expect(queue.snapshot().pending.map(({ id }) => id)).toEqual([second.ok && second.id]);

    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].cleanup.resolve("intro.mp4");
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(queue.enqueue("intro")).toMatchObject({ ok: true });
    const shutdown = queue.shutdown();
    workers[1].cleanup.reject(new Error("aborted"));
    await shutdown;
  });

  it("bounds pending jobs independently of recent results and evicts the oldest result first", async () => {
    const { queue, workers } = renderQueue(1, 1);
    queue.enqueue("intro");
    queue.enqueue("demo");
    expect(queue.enqueue("credits")).toEqual({ ok: false, reason: "queue-full" });

    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].cleanup.resolve("intro.mp4");
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(queue.enqueue("credits")).toMatchObject({ ok: true });

    workers[1].cleanup.resolve("demo.mp4");
    await vi.waitFor(() => expect(workers).toHaveLength(3));
    expect(queue.snapshot().recent.map(({ target }) => target)).toEqual(["demo"]);
    expect(queue.snapshot().running?.target).toBe("credits");
    workers[2].cleanup.resolve("credits.mp4");
    await vi.waitFor(() => expect(queue.snapshot().running).toBeNull());
  });

  it("closes admission, drops pending work and waits for the aborted worker to clean up", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue("intro");
    queue.enqueue("demo");
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    const stopped = vi.fn();
    const shutdown = queue.shutdown().then(stopped);
    expect(queue.enqueue("credits")).toEqual({ ok: false, reason: "queue-closed" });
    expect(queue.snapshot().pending).toEqual([]);
    expect(workers[0].signal.aborted).toBe(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(stopped).not.toHaveBeenCalled();
    expect(queue.snapshot().running?.target).toBe("intro");

    workers[0].cleanup.reject(new Error("aborted"));
    await shutdown;
    expect(stopped).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(1);
    expect(queue.snapshot().running).toBeNull();
    expect(queue.snapshot().recent).toEqual([{ id: expect.any(String), target: "intro", state: "canceled" }]);
  });

  it("can run with no waiting space or retained results", async () => {
    const { queue, workers } = renderQueue(0, 0);
    expect(queue.enqueue("intro")).toMatchObject({ ok: true });
    expect(queue.enqueue("demo")).toEqual({ ok: false, reason: "queue-full" });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].cleanup.resolve("intro.mp4");
    await vi.waitFor(() => expect(queue.snapshot().running).toBeNull());
    expect(queue.snapshot().recent).toEqual([]);
  });

  it.each([-1, 0.5, Number.POSITIVE_INFINITY])("rejects an invalid queue limit %s", (limit) => {
    expect(() => renderQueue(limit, 1)).toThrow(RangeError);
    expect(() => renderQueue(1, limit)).toThrow(RangeError);
  });

  it("starts a new launch empty with fresh job IDs for the same project", async () => {
    const { queue, workers } = renderQueue();
    const first = queue.enqueue("intro");
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].cleanup.resolve("intro.mp4");
    await vi.waitFor(() => expect(queue.snapshot().recent).toHaveLength(1));
    await queue.shutdown();

    const restart = renderQueue();
    expect(restart.queue.snapshot()).toEqual({ running: null, pending: [], recent: [] });
    const next = restart.queue.enqueue("intro");
    expect(next).toMatchObject({ ok: true });
    expect(next).not.toEqual(first);
    await restart.queue.shutdown();
    expect(restart.workers).toHaveLength(0);
  });
});
