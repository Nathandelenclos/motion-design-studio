import { afterEach, describe, expect, it, vi } from "vitest";
import { RenderJobError, type GuardedRenderJobRenderer } from "./ports/render-job-renderer.js";
import type { RenderPublication } from "./ports/render-publication.js";
import { RenderJobQueue } from "./render-job-queue.js";
import { CancelRenderJobUseCase } from "./use-cases/cancel-render-job.js";
import { ReadRenderQueueUseCase } from "./use-cases/read-render-queue.js";

const projectDirectory = "/projects/demo";
const intro = "videos/intro/out/video.mp4";
const demo = "videos/demo/out/video.mp4";
const credits = "videos/credits/out/video.mp4";
const staged = { path: "/worker/video.mp4", fingerprint: null, sources: { paths: [], readStartedAt: 0 } };

function expected(target: string) {
  const media = { path: target, revision: null, parents: [] };
  return { videoSlug: target.split("/")[1], media, receipt: { ...media, path: `${target}.json` } };
}

function renderQueue(queued = 2, recent = 2, launchId = "launch-1") {
  const workers: Array<Parameters<GuardedRenderJobRenderer["render"]>[0] & {
    cleanup: PromiseWithResolvers<void>;
    finishPublication(): void;
  }> = [];
  const publication: RenderPublication = {
    prepare: async (_root, target) => expected(target),
    verify: async () => {},
    publish: vi.fn<RenderPublication["publish"]>(async (_root, { media }) => ({ status: "published", output: media.path })),
  };
  const renderer: GuardedRenderJobRenderer = {
    render(input) {
      expect(input.projectDirectory).toBe(projectDirectory);
      const cleanup = Promise.withResolvers<void>();
      workers.push({ ...input, cleanup, finishPublication() {
        expect(input.beginPublication()).toBe(true);
        cleanup.resolve(input.publish(staged).then(() => {}));
      } });
      return cleanup.promise;
    },
  };
  return { queue: new RenderJobQueue(projectDirectory, { renderer, publication, id: () => launchId }, { queued, recent }), workers, publication };
}

describe("render job queue", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("observes repeated progress only when it changes the queue", async () => {
    const { queue, workers } = renderQueue();
    const read = new ReadRenderQueueUseCase(queue);
    const observed = vi.fn(() => read.execute());
    const unsubscribe = queue.subscribe(observed);

    expect(read.execute()).toEqual({ available: true, revision: 0, queued: [], rendering: null, recent: [] });
    expect(queue.enqueue(expected(intro))).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const progress = { phase: "rendering", percentage: 40 } as const;
    workers[0].reportProgress(progress);
    workers[0].reportProgress(progress);
    expect(observed.mock.results.map(({ value }) => value.revision)).toEqual([1, 2]);
    unsubscribe();
    workers[0].finishPublication();
    await vi.waitFor(() => expect(read.execute().rendering).toBeNull());
  });

  it("refuses cancellation of a job from another launch", () => {
    const { queue } = renderQueue();
    const cancel = new CancelRenderJobUseCase(queue);
    const observed = vi.fn();
    queue.subscribe(observed);

    expect(cancel.execute({ id: "another-launch:1" })).toBe("unknown-job");
    expect(observed).not.toHaveBeenCalled();
  });

  it("observes a cancellation request once before the worker stops", async () => {
    const { queue, workers } = renderQueue();
    const read = new ReadRenderQueueUseCase(queue);
    const cancel = new CancelRenderJobUseCase(queue);
    const observed = vi.fn(() => read.execute());
    queue.subscribe(observed);
    const job = queue.enqueue(expected(intro));
    if (!job.ok) throw new Error("Expected admission.");
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const progress = { phase: "rendering", percentage: 40 } as const;
    workers[0].reportProgress(progress);

    expect(cancel.execute({ id: job.id })).toBe("cancel-requested");
    expect(cancel.execute({ id: job.id })).toBe("unchanged");
    expect(observed.mock.results.at(-1)?.value).toMatchObject({
      revision: 3, rendering: { state: "cancel-requested", progress },
    });
    workers[0].cleanup.reject(workers[0].signal.reason);
    await vi.waitFor(() => expect(read.execute()).toMatchObject({
      revision: 4, rendering: null, recent: [{ id: job.id, state: "canceled" }],
    }));
  });

  it("stops notifying an unsubscribed observer before a render finishes", async () => {
    const { queue, workers } = renderQueue();
    const read = new ReadRenderQueueUseCase(queue);
    const cancel = new CancelRenderJobUseCase(queue);
    const observed = vi.fn(() => read.execute());
    const unsubscribe = queue.subscribe(observed);
    const job = queue.enqueue(expected(intro));
    if (!job.ok) throw new Error("Expected admission.");
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const worker = workers[0];
    worker.reportProgress({ phase: "rendering", percentage: 40 });
    cancel.execute({ id: job.id });

    unsubscribe();
    worker.cleanup.reject(worker.signal.reason);
    await vi.waitFor(() => expect(read.execute()).toMatchObject({
      revision: 4, rendering: null, recent: [{ id: job.id, state: "canceled" }],
    }));
    expect(observed).toHaveBeenCalledTimes(3);
  });

  it("reads an empty disabled queue and rejects cancels without a renderer", () => {
    expect(new ReadRenderQueueUseCase(undefined).execute()).toEqual({
      available: false, revision: 0, queued: [], rendering: null, recent: [],
    });
    expect(new CancelRenderJobUseCase(undefined).execute({ id: "previous-launch:1" })).toBe("unknown-job");
  });

  it("starts distinct targets in FIFO order even when a render fails", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));
    queue.enqueue(expected(credits));

    await vi.waitFor(() => expect(workers[0]?.target).toBe(intro));
    expect(queue.snapshot().queued.map(({ target }) => target)).toEqual([demo, credits]);
    workers[0].finishPublication();
    await vi.waitFor(() => expect(workers[1]?.target).toBe(demo));
    workers[1].cleanup.reject(new Error("worker failure"));
    await vi.waitFor(() => expect(workers[2]?.target).toBe(credits));
    workers[2].finishPublication();
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
  });

  it("holds the single rendering slot through worker cleanup", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(workers.map(({ target }) => target)).toEqual([intro]);

    workers[0].finishPublication();
    await vi.waitFor(() => expect(workers[1]?.target).toBe(demo));
    workers[1].finishPublication();
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
  });

  it.each([undefined, -1, 0.5, NaN, 0, 27])("projects a safe failure with reported frame %s", async (frame) => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    workers[0].reportProgress({ phase: "rendering", renderedFrames: 8, totalFrames: 20, percentage: 40 });
    workers[0].cleanup.reject(new RenderJobError("private diagnostic at /projects/demo/scene.ts", frame));

    await vi.waitFor(() => expect(queue.snapshot().recent).toEqual([
      {
        id: "launch-1:1", target: intro, state: "failed", phase: "rendering",
        code: "render-failed", message: "The render failed.", ...(frame === 0 || frame === 27 ? { frame } : {}),
      },
    ]));
  });

  it("retains the path of a completed render", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    workers[0].finishPublication();

    await vi.waitFor(() => expect(queue.snapshot().recent).toEqual([
      { id: "launch-1:1", target: intro, state: "complete", path: intro },
    ]));
  });

  it("retains the slot when worker cleanup fails after publication", async () => {
    vi.useFakeTimers();
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const worker = workers[0];
    expect(worker.beginPublication()).toBe(true);
    await worker.publish(staged);

    worker.cleanup.reject(new Error("worker cleanup failed"));

    await vi.waitFor(() => expect(queue.snapshot().rendering?.publication).toEqual({ status: "cleanup-uncertain", output: intro }));
    expect(queue.snapshot().queued.map(({ target }) => target)).toEqual([demo]);
    expect(queue.snapshot().recent).toEqual([]);
    expect(queue.enqueue(expected(intro))).toEqual({ ok: false, reason: "duplicate-target" });
    expect(workers).toHaveLength(1);
    const shutdown = queue.shutdown();
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(shutdown).resolves.toBe("cleanup-pending");
  });

  it("rejects repeat starts while the same target is rendering or queued", () => {
    const { queue } = renderQueue();
    const first = queue.enqueue(expected(intro));
    const second = queue.enqueue(expected(demo));
    expect(queue.enqueue(expected(intro))).toEqual({ ok: false, reason: "duplicate-target" });
    expect(queue.enqueue(expected(demo))).toEqual({ ok: false, reason: "duplicate-target" });
    expect(queue.snapshot().rendering?.id).toBe(first.ok && first.id);
    expect(queue.snapshot().queued.map(({ id }) => id)).toEqual([second.ok && second.id]);
  });

  it("accepts a repeat start after the previous render of that target completes", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));

    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].finishPublication();
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(queue.enqueue(expected(intro))).toMatchObject({ ok: true });

    workers[1].finishPublication();
    await vi.waitFor(() => expect(workers).toHaveLength(3));
    workers[2].finishPublication();
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
  });

  it("bounds queued jobs independently of recent results", async () => {
    const { queue, workers } = renderQueue(1, 1);
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));
    expect(queue.enqueue(expected(credits))).toEqual({ ok: false, reason: "queue-full" });

    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].finishPublication();
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(queue.enqueue(expected(credits))).toMatchObject({ ok: true });

    workers[1].finishPublication();
    await vi.waitFor(() => expect(workers).toHaveLength(3));
    expect(queue.snapshot().rendering?.target).toBe(credits);
    workers[2].finishPublication();
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
  });

  it("evicts the oldest result when recent results reach their limit", async () => {
    const { queue, workers } = renderQueue(2, 1);
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));

    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].finishPublication();
    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(queue.snapshot().recent.map(({ target }) => target)).toEqual([intro]);

    workers[1].finishPublication();
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
    expect(queue.snapshot().recent.map(({ target }) => target)).toEqual([demo]);
  });

  it("closes admission, drops queued jobs and waits for cancellation cleanup on shutdown", async () => {
    vi.useFakeTimers();
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    const stopped = vi.fn();
    const shutdown = queue.shutdown().then(stopped);
    expect(queue.enqueue(expected(credits))).toEqual({ ok: false, reason: "queue-closed" });
    expect(queue.snapshot().queued).toEqual([]);
    expect(workers[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(stopped).not.toHaveBeenCalled();
    expect(queue.snapshot().rendering?.target).toBe(intro);

    workers[0].cleanup.reject(workers[0].signal.reason);
    await shutdown;
    expect(stopped).toHaveBeenCalledExactlyOnceWith("stopped");
    expect(vi.getTimerCount()).toBe(0);
    expect(workers).toHaveLength(1);
    expect(queue.snapshot().rendering).toBeNull();
    expect(queue.snapshot().recent).toEqual([{ id: "launch-1:1", target: intro, state: "canceled" }]);
  });

  it("keeps the published path when shutdown races a successful render", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    expect(workers[0].beginPublication()).toBe(true);
    const shutdown = queue.shutdown();
    expect(workers[0].signal.aborted).toBe(false);
    expect(queue.snapshot().rendering?.progress.phase).toBe("publication");
    await workers[0].publish(staged);
    workers[0].cleanup.resolve();
    await expect(shutdown).resolves.toBe("stopped");

    expect(queue.snapshot().recent).toEqual([{ id: "launch-1:1", target: intro, state: "complete", path: intro }]);
  });

  it("keeps a renderer failure when shutdown races publication", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));

    expect(workers[0].beginPublication()).toBe(true);
    const shutdown = queue.shutdown();
    workers[0].cleanup.reject(new Error("publication failed"));
    await shutdown;

    expect(queue.snapshot().recent).toEqual([{
      id: "launch-1:1", target: intro, state: "failed", phase: "publication",
      code: "publication-failed", message: "The render could not be published.",
    }]);
  });

  it("reports an unknown job when asked to cancel another launch's job", () => {
    const { queue } = renderQueue();
    queue.enqueue(expected(intro));

    expect(queue.cancel("elsewhere:1")).toBe("unknown-job");
  });

  it("leaves a canceled waiting job unchanged on repeat cancellation", () => {
    const { queue } = renderQueue();
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));
    expect(queue.cancel("launch-1:2")).toBe("canceled");

    expect(queue.cancel("launch-1:2")).toBe("unchanged");
  });

  it("cancels a waiting job without starting its worker", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));
    expect(queue.cancel("launch-1:2")).toBe("canceled");
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].finishPublication();
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
    expect(workers.map(({ target }) => target)).toEqual([intro]);
    expect(queue.snapshot().recent[0]).toEqual({ id: "launch-1:2", target: demo, state: "canceled" });
  });

  it("denies publication during abort notification when cancellation wins", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const worker = workers[0];
    const onAbort = vi.fn(() => [queue.snapshot().rendering?.state, worker.beginPublication()]);
    worker.signal.addEventListener("abort", onAbort);

    expect(queue.cancel("launch-1:1")).toBe("cancel-requested");
    expect(onAbort.mock.results).toEqual([{ type: "return", value: ["cancel-requested", false] }]);
  });

  it("leaves an active cancellation unchanged on repeat cancellation", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    queue.cancel("launch-1:1");

    expect(queue.cancel("launch-1:1")).toBe("unchanged");
  });

  it("leaves a publishing job unchanged on cancellation", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const worker = workers[0];
    expect(worker.beginPublication()).toBe(true);

    expect(queue.cancel("launch-1:1")).toBe("unchanged");
    expect(worker.signal.aborted).toBe(false);
  });

  it("ignores progress after cancellation is requested", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const worker = workers[0];
    const progress = { phase: "rendering", renderedFrames: 5, totalFrames: 20, percentage: 25 } as const;
    worker.reportProgress(progress);
    queue.cancel("launch-1:1");

    worker.reportProgress({ phase: "encoding" });

    expect(queue.snapshot().rendering?.progress).toEqual(progress);
  });

  it("refuses a duplicate target during cancellation cleanup", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    queue.cancel("launch-1:1");

    expect(queue.enqueue(expected(intro))).toEqual({ ok: false, reason: "duplicate-target" });
  });

  it("hands over the slot only after cancellation cleanup", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    queue.cancel("launch-1:1");
    const worker = workers[0];
    expect(workers).toHaveLength(1);

    worker.cleanup.reject(worker.signal.reason);

    await vi.waitFor(() => expect(workers).toHaveLength(2));
    expect(workers[1].target).toBe(demo);
    expect(queue.snapshot().recent[0]?.state).toBe("canceled");
    workers[1].finishPublication();
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
  });

  it("ignores progress from a canceled worker after the slot changes hands", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const worker = workers[0];
    queue.cancel("launch-1:1");
    worker.cleanup.reject(worker.signal.reason);
    await vi.waitFor(() => expect(workers[1]?.target).toBe(demo));

    worker.reportProgress({ phase: "bundling" });
    expect(queue.snapshot().rendering?.progress).toEqual({ phase: "preparation" });
  });

  it("refuses publication from a canceled worker after the slot changes hands", async () => {
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    queue.enqueue(expected(demo));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const worker = workers[0];
    queue.cancel("launch-1:1");
    worker.cleanup.reject(worker.signal.reason);
    await vi.waitFor(() => expect(workers[1]?.target).toBe(demo));

    expect(worker.beginPublication()).toBe(false);
  });

  it("only lets the active renderer hand a staged file to the publisher once after entering publication", async () => {
    const { queue, workers, publication } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const worker = workers[0];
    await expect(worker.publish(staged)).rejects.toThrow("Publication was not authorized.");
    expect(publication.publish).not.toHaveBeenCalled();

    expect(worker.beginPublication()).toBe(true);
    await worker.publish(staged);
    worker.cleanup.resolve();
    await expect(worker.publish(staged)).rejects.toThrow("Publication was not authorized.");
    expect(publication.publish).toHaveBeenCalledExactlyOnceWith(projectDirectory, expected(intro), staged);
    await vi.waitFor(() => expect(queue.snapshot().recent[0]).toMatchObject({ state: "complete", path: intro }));
  });

  it("reports pending cleanup at the shared shutdown deadline", async () => {
    vi.useFakeTimers();
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const shutdown = queue.shutdown();
    expect(queue.shutdown()).toBe(shutdown);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(shutdown).resolves.toBe("cleanup-pending");
    expect(queue.snapshot().rendering).toMatchObject({ target: intro, state: "cancel-requested" });
    expect(queue.enqueue(expected(demo))).toEqual({ ok: false, reason: "queue-closed" });
  });

  it("records a worker failure after the shutdown deadline", async () => {
    vi.useFakeTimers();
    const { queue, workers } = renderQueue();
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    const shutdown = queue.shutdown();
    await vi.advanceTimersByTimeAsync(10_000);
    await shutdown;

    workers[0].cleanup.reject(new Error("unrelated worker failure"));
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
    await expect(queue.shutdown()).resolves.toBe("stopped");
    expect(queue.snapshot().rendering).toBeNull();
    expect(queue.snapshot().recent).toEqual([{
      id: "launch-1:1", target: intro, state: "failed", phase: "preparation",
      code: "render-failed", message: "The render failed.",
    }]);
  });

  it("admits only the active render when the waiting limit is zero", async () => {
    const { queue, workers } = renderQueue(0);
    expect(queue.enqueue(expected(intro))).toMatchObject({ ok: true });
    expect(queue.enqueue(expected(demo))).toEqual({ ok: false, reason: "queue-full" });
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].finishPublication();
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());
  });

  it("discards completed results when the retention limit is zero", async () => {
    const { queue, workers } = renderQueue(2, 0);
    queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].finishPublication();
    await vi.waitFor(() => expect(queue.snapshot().rendering).toBeNull());

    expect(queue.snapshot().recent).toEqual([]);
  });

  it.each([-1, 0.5, Number.POSITIVE_INFINITY])("rejects an invalid queue limit %s", (limit) => {
    expect(() => renderQueue(limit, 1)).toThrow(RangeError);
    expect(() => renderQueue(1, limit)).toThrow(RangeError);
  });

  it("starts a new launch empty with fresh job IDs for the same project", async () => {
    const { queue, workers } = renderQueue();
    const first = queue.enqueue(expected(intro));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    workers[0].finishPublication();
    await vi.waitFor(() => expect(queue.snapshot().recent).toHaveLength(1));
    await queue.shutdown();

    const restart = renderQueue(2, 2, "launch-2");
    expect(restart.queue.snapshot()).toEqual({ rendering: null, queued: [], recent: [] });
    expect(restart.queue.enqueue(expected(intro))).toEqual({ ok: true, id: "launch-2:1" });
    expect(first).toEqual({ ok: true, id: "launch-1:1" });
    await restart.queue.shutdown();
    expect(restart.workers).toHaveLength(0);
  });
});
