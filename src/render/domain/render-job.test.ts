import { describe, expect, it } from "vitest";
import { checkRenderApproval, checkRenderApprovalExpiry, type RenderJobProgress, RenderQueue } from "./render-job.js";

function expected(path: string) {
  const media = { path, revision: null, parents: [] };
  return { videoSlug: "intro", media, receipt: { ...media, path: `${path}.json` } };
}

describe("render publication approval", () => {
  const absent = expected("videos/intro/out/video.mp4");
  const digest = (value: string) => value;

  it("allows an unapproved first publication", () => {
    expect(checkRenderApproval(absent, undefined, digest)).toEqual({ ok: true });
  });

  it.each([
    ["past the deadline", 101, { ok: false, reason: "expired-approval" }],
    ["at the deadline", 100, { ok: false, reason: "expired-approval" }],
    ["before the deadline", 99, { ok: true }],
  ])("checks approval expiry %s", (_description, now, result) => {
    expect(checkRenderApprovalExpiry(100, now)).toEqual(result);
  });

  it.each(["media", "receipt"] as const)("binds approval to both targets when %s exists", (existing) => {
    const snapshot = { ...absent, [existing]: { ...absent[existing], revision: "existing", parents: ["original"] } };
    const targets = [snapshot.media, snapshot.receipt];
    const currentRevision = JSON.stringify(targets.map(({ path, revision, parents }) => [path, revision, parents]));
    expect(checkRenderApproval(snapshot, undefined, digest)).toEqual({
      ok: false,
      reason: "confirmation-required",
      currentRevision,
      targets: targets.map(({ path, revision }) => ({ path, revision })),
    });
    expect(checkRenderApproval(snapshot, currentRevision, digest)).toEqual({ ok: true });
    expect(checkRenderApproval(absent, currentRevision, digest)).toEqual({ ok: false, reason: "stale-approval" });
    const moved = { ...snapshot, [existing]: { ...snapshot[existing], parents: ["replacement"] } };
    expect(checkRenderApproval(moved, currentRevision, digest)).toEqual({ ok: false, reason: "stale-approval" });
  });
});

describe("render queue state", () => {
  it("keeps a terminal result when a late outcome arrives", () => {
    const queue = new RenderQueue("launch", { queued: 1, recent: 1 });
    const target = "videos/intro/out/video.mp4";
    queue.enqueue(expected(target));
    expect(queue.beginPublication("launch:1")).toBe(true);
    queue.finish("launch:1", { state: "complete", path: target });

    queue.finish("launch:1", { state: "canceled" });

    expect(queue.snapshot().recent).toEqual([{ id: "launch:1", target, state: "complete", path: target }]);
  });

  it("does not accept completion when cancellation has blocked publication", () => {
    const queue = new RenderQueue("launch", { queued: 0, recent: 1 });
    queue.enqueue(expected("intro"));
    queue.cancel("launch:1");
    expect(queue.beginPublication("launch:1")).toBe(false);
    queue.finish("launch:1", { state: "complete", path: "intro" });
    expect(queue.snapshot().recent[0]).toMatchObject({ state: "failed", code: "render-failed" });
  });

  it("grants publication again to the job already publishing", () => {
    const queue = new RenderQueue("launch", { queued: 0, recent: 1 });
    queue.enqueue(expected("intro"));
    expect(queue.beginPublication("launch:1")).toBe(true);

    expect(queue.beginPublication("launch:1")).toBe(true);
  });

  it("ignores progress once publication has begun", () => {
    const queue = new RenderQueue("launch", { queued: 0, recent: 1 });
    queue.enqueue(expected("intro"));
    queue.reportProgress("launch:1", { phase: "rendering", renderedFrames: 20, totalFrames: 20 });
    queue.beginPublication("launch:1");

    queue.reportProgress("launch:1", { phase: "encoding", percentage: 80 });

    expect(queue.snapshot().rendering?.progress).toStrictEqual({
      phase: "publication", renderedFrames: 20, totalFrames: 20,
    });
  });

  it.each<[string, Partial<RenderJobProgress>, Partial<RenderJobProgress>]>([
    ["NaN rendered count", { renderedFrames: NaN }, { totalFrames: 20, percentage: 25.5 }],
    ["negative rendered count", { renderedFrames: -1 }, { totalFrames: 20, percentage: 25.5 }],
    ["fractional rendered count", { renderedFrames: 0.5 }, { totalFrames: 20, percentage: 25.5 }],
    ["rendered count above total", { renderedFrames: 21 }, { totalFrames: 20, percentage: 25.5 }],
    ["NaN total", { totalFrames: NaN }, { renderedFrames: 0, percentage: 25.5 }],
    ["negative total", { totalFrames: -1 }, { renderedFrames: 0, percentage: 25.5 }],
    ["fractional total", { totalFrames: 0.5 }, { renderedFrames: 0, percentage: 25.5 }],
    ["NaN percentage", { percentage: NaN }, { renderedFrames: 0, totalFrames: 20 }],
    ["percentage below zero", { percentage: -1 }, { renderedFrames: 0, totalFrames: 20 }],
    ["percentage above 100", { percentage: 101 }, { renderedFrames: 0, totalFrames: 20 }],
  ])("omits a %s from progress", (_name, invalid, progress) => {
    const queue = new RenderQueue("launch", { queued: 0, recent: 1 });
    queue.enqueue(expected("intro"));

    queue.reportProgress("launch:1", { phase: "rendering", renderedFrames: 0, totalFrames: 20, percentage: 25.5, ...invalid });

    expect(queue.snapshot().rendering?.progress).toStrictEqual({ phase: "rendering", ...progress });
  });

  it("reserves immediately when the waiting limit is zero", () => {
    const queue = new RenderQueue("launch", { queued: 0, recent: 1 });
    expect(queue.enqueue(expected("intro"))).toMatchObject({ ok: true, reserved: { target: "intro" } });
    expect(queue.snapshot().queued).toEqual([]);
    expect(queue.enqueue(expected("demo"))).toEqual({ ok: false, reason: "queue-full" });
    queue.finish("launch:1", { state: "canceled" });
    expect(queue.enqueue(expected("demo"))).toMatchObject({ ok: true, reserved: { target: "demo" } });
  });

  it("reuses waiting capacity after cancellation", () => {
    const queue = new RenderQueue("launch", { queued: 1, recent: 1 });
    queue.enqueue(expected("intro"));
    queue.enqueue(expected("demo"));
    expect(queue.enqueue(expected("credits"))).toEqual({ ok: false, reason: "queue-full" });
    expect(queue.cancel("launch:2")).toBe("canceled");
    expect(queue.enqueue(expected("demo"))).toEqual({ ok: true, id: "launch:3" });
  });

  it("reserves the next waiting job when the active job settles", () => {
    const queue = new RenderQueue("launch", { queued: 1, recent: 1 });
    queue.enqueue(expected("intro"));
    queue.enqueue(expected("demo"));
    queue.cancel("launch:2");
    queue.enqueue(expected("demo"));

    expect(queue.finish("launch:1", { state: "canceled" })).toEqual({
      id: "launch:3", target: "demo", expected: expected("demo"),
    });
    expect(queue.snapshot().rendering?.id).toBe("launch:3");
    expect(queue.snapshot().queued).toEqual([]);
  });
});
