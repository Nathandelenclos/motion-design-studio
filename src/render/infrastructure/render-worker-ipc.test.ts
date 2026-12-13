import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRenderWorkerSender,
  encodeRenderWorkerRequest,
  readRenderWorkerMessage,
  type RenderWorkerRequest,
} from "./render-worker-ipc.js";
import { readRenderWorkerRequest } from "./render-worker.js";

const job = "current-job";
const progress = { kind: "progress", phase: "rendering", renderedFrames: 5, totalFrames: 10, percentage: 50 };
const failure = { kind: "failure", code: "network-refused", frame: 17 };

function read(message: object) {
  return readRenderWorkerMessage(JSON.stringify({ job, ...message }), job);
}

describe("render worker IPC", () => {
  afterEach(() => vi.useRealTimers());

  it.each([0, 100])("accepts progress at %i percent", (percentage) => {
    expect(read({ ...progress, percentage })).toEqual({
      kind: "progress", progress: { phase: "rendering", renderedFrames: 5, totalFrames: 10, percentage },
    });
  });

  it.each([
    { percentage: -1 }, { percentage: 101 }, { percentage: "50" },
    { renderedFrames: -1 }, { renderedFrames: 11 },
    { totalFrames: 1.5 }, { totalFrames: Number.MAX_SAFE_INTEGER + 1 },
    { phase: "publication" }, { phase: "unknown" }, { extra: true },
  ])("rejects invalid progress %j", (change) => {
    expect(read({ ...progress, ...change })).toBe("invalid");
  });

  it("accepts a network refusal with a failing frame", () => {
    expect(read(failure)).toEqual(failure);
  });

  it.each([0, Number.MAX_SAFE_INTEGER])("accepts a valid failure frame %i", (frame) => {
    expect(read({ ...failure, frame })).toEqual({ ...failure, frame });
  });

  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1, "17", null])("rejects an invalid failure frame %j", (frame) => {
    expect(read({ ...failure, frame })).toBe("invalid");
  });

  it("rejects unknown failure codes and extra result keys", () => {
    expect(read({ ...failure, code: "unknown" })).toBe("invalid");
    expect(read({ ...failure, detail: "private diagnostic" })).toBe("invalid");
    expect(read({ kind: "success", destination: "/other" })).toBe("invalid");
  });

  it("limits the start request and received messages to 8192 UTF-8 bytes", () => {
    const request: RenderWorkerRequest = {
      kind: "start", job, projectDirectory: "/", videoSlug: "intro", format: "mp4",
    };
    const remaining = 8192 - Buffer.byteLength(JSON.stringify(request));
    const padding = "é".repeat(Math.floor(remaining / 2)) + "x".repeat(remaining % 2);
    request.projectDirectory += padding;
    expect(Buffer.byteLength(encodeRenderWorkerRequest(request))).toBe(8192);
    expect(() => encodeRenderWorkerRequest({ ...request, projectDirectory: `${request.projectDirectory}x` }))
      .toThrow("Render worker input is too large.");

    const result = JSON.stringify({ job, kind: "success" });
    const padded = result.padEnd(8192, " ");
    expect(readRenderWorkerMessage(padded, job)).toEqual({ kind: "success" });
    expect(readRenderWorkerMessage(`${padded} `, job)).toBe("invalid");
    const oversizedJob = "é".repeat(4096);
    expect(readRenderWorkerMessage(JSON.stringify({ job: oversizedJob, kind: "success" }), oversizedJob)).toBe("invalid");
  });

  it("bounds worker messages before sending them", () => {
    const transmit = vi.fn();
    const send = createRenderWorkerSender("é".repeat(4096), transmit);
    expect(() => send({ kind: "success" })).toThrow("Render worker output is too large.");
    expect(transmit).not.toHaveBeenCalled();
  });

  it("throttles progress without delaying the terminal result", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const transmit = vi.fn();
    const send = createRenderWorkerSender(job, transmit);
    const update = { kind: "progress", progress: { phase: "rendering", percentage: 50 } } as const;
    send(update);
    send(update);
    vi.advanceTimersByTime(99);
    send(update);
    expect(transmit).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1);
    send({ ...update, progress: { phase: "encoding", percentage: 90 } });
    send({ kind: "failure", code: "network-refused" });
    send(update);
    send({ kind: "success" });
    expect(transmit.mock.calls.map(([raw]) => readRenderWorkerMessage(raw, job))).toEqual([
      update,
      { kind: "progress", progress: { phase: "encoding", percentage: 90 } },
      { kind: "failure", code: "network-refused", frame: undefined },
    ]);
  });

  it("reports a newly started phase before the progress interval expires", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const transmit = vi.fn();
    const send = createRenderWorkerSender(job, transmit);
    const preparation = { kind: "progress", progress: { phase: "preparation" } } as const;
    const bundling = { kind: "progress", progress: { phase: "bundling" } } as const;
    send(preparation);
    vi.advanceTimersByTime(1);
    send(bundling);
    expect(transmit.mock.calls.map(([raw]) => readRenderWorkerMessage(raw, job))).toEqual([preparation, bundling]);
  });
});

it("accepts only a bounded start request with a canonical-shaped project path", () => {
  const request = {
    kind: "start", job: "12345678-1234-1234-1234-123456789abc",
    projectDirectory: "/a project", videoSlug: "intro", format: "gif",
  };
  expect(readRenderWorkerRequest(JSON.stringify(request))).toEqual(request);
  for (const change of [
    { projectDirectory: "relative" }, { projectDirectory: "/a/../project" },
    { videoSlug: ".." }, { format: "wav" }, { job: "unknown" }, { output: "/outside" },
  ]) {
    expect(readRenderWorkerRequest(JSON.stringify({ ...request, ...change }))).toBeUndefined();
  }
  expect(readRenderWorkerRequest(JSON.stringify(request).padEnd(8193))).toBeUndefined();
});
