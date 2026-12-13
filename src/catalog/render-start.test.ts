import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { type RenderPublicationExpectation, StartRenderJobUseCase } from "../render/index.js";
import { renderStartCommand } from "./render-start.js";

const videoSlug = "demo";
const media = { path: "videos/demo/out/demo.mp4", revision: null, parents: [] };
const receipt = { path: "videos/demo/render-receipts/demo.mp4.json", revision: null, parents: [] };
const emptyTargets: RenderPublicationExpectation = { videoSlug, media, receipt };
const existingTargets = { ...emptyTargets, media: { ...media, revision: "previous" } };
const now = () => 0;

describe("render start command", () => {
  it.each([
    ["duplicate-target", "A render for this target is already active."],
    ["queue-full", "The render queue is full."],
    ["queue-closed", "The render queue is closed."],
  ] as const)("maps %s to a conflict", async (reason, message) => {
    const start = new StartRenderJobUseCase({
      prepare: async () => emptyTargets,
      enqueue: () => ({ ok: false, reason }),
    }, now);

    await expect(renderStartCommand(start, z.string()).run({ videoSlug }))
      .rejects.toMatchObject({ code: "conflict", message });
  });

  it("enqueues the confirmed expectations after preparing them again", async () => {
    const prepare = vi.fn(async () => existingTargets);
    const enqueue = vi.fn(() => ({ ok: true, id: "launch:1" } as const));
    const start = new StartRenderJobUseCase({ prepare, enqueue }, now);
    const confirm = vi.fn(async () => true);

    await expect(renderStartCommand(start, z.string()).run({ videoSlug }, { confirm }))
      .resolves.toEqual({ id: "launch:1" });
    expect(confirm).toHaveBeenCalledExactlyOnceWith("Replace the existing render output or receipt?", {
      targets: [
        { path: media.path, revision: "previous" },
        { path: receipt.path, revision: null },
      ],
    });
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(existingTargets);
  });

  it("does not enqueue a replacement when confirmation is declined", async () => {
    const prepare = vi.fn(async () => existingTargets);
    const enqueue = vi.fn(() => ({ ok: true, id: "launch:1" } as const));
    const start = new StartRenderJobUseCase({ prepare, enqueue }, now);
    const confirm = vi.fn(async () => false);

    await expect(renderStartCommand(start, z.string()).run({ videoSlug }, { confirm }))
      .rejects.toMatchObject({ code: "confirmation-required" });
    expect(confirm).toHaveBeenCalledOnce();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("refuses confirmation when the target changes before the retry", async () => {
    const prepare = vi.fn(async () => emptyTargets).mockResolvedValueOnce(existingTargets);
    const enqueue = vi.fn(() => ({ ok: true, id: "launch:1" } as const));
    const start = new StartRenderJobUseCase({ prepare, enqueue }, now);

    await expect(renderStartCommand(start, z.string()).run({ videoSlug }, { confirm: async () => true }))
      .rejects.toMatchObject({ code: "conflict", message: "The render targets changed. Submit again." });
    expect(enqueue).not.toHaveBeenCalled();
  });
});
