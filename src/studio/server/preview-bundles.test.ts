import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PreviewBundles } from "./preview-bundles.js";

const video = {
  id: "video",
  fps: 30,
  durationInFrames: 120,
  scenes: [{ id: "scene", from: 0, durationInFrames: 120 }],
};

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true });
});

describe("Preview bundles", () => {
  it("reuses a bundle for data refreshes and publishes a new bundle after a scene edit", async () => {
    const work = await mkdtemp(`${tmpdir()}/mds-bundle-test-`);
    roots.push(work);
    const build = vi.fn(async () => {});
    const bundles = new PreviewBundles(work, "http://127.0.0.1:3101/cap", build);
    const [first, concurrent] = await Promise.all([bundles.prepare(video), bundles.prepare(video)]);
    expect(first).toBe(concurrent);
    expect(await bundles.prepare({ ...video })).toBe(first);
    expect(build).toHaveBeenCalledOnce();
    bundles.invalidate();
    const next = await bundles.prepare(video);
    expect(next).not.toBe(first);
    expect(build).toHaveBeenCalledTimes(2);
  });

  it.each([{ fps: 24 }, { durationInFrames: 125 }])(
    "prepares a new bundle when video timing changes to %j",
    async (timing) => {
      const work = await mkdtemp(`${tmpdir()}/mds-bundle-test-`);
      roots.push(work);
      const build = vi.fn(async () => {});
      const bundles = new PreviewBundles(work, "http://127.0.0.1:3101/cap", build);
      const first = await bundles.prepare(video);
      expect(await bundles.prepare({ ...video, ...timing })).not.toBe(first);
      expect(build).toHaveBeenCalledTimes(2);
    },
  );

  it("keeps the previous bundle available while a replaced iframe can still load assets", async () => {
    const work = await mkdtemp(`${tmpdir()}/mds-bundle-test-`);
    roots.push(work);
    const bundles = new PreviewBundles(
      work,
      "http://127.0.0.1:3101/cap",
      vi.fn(async () => {}),
    );
    const first = await bundles.prepare(video);
    const id = (url: string) => new URL(url).pathname.split("/").at(-2) ?? "";
    bundles.invalidate();
    const second = await bundles.prepare(video);
    expect(bundles.directory(id(first))).toBeDefined();
    bundles.invalidate();
    await bundles.prepare(video);
    expect(bundles.directory(id(first))).toBeUndefined();
    expect(bundles.directory(id(second))).toBeDefined();
  });

  it("retries a failed compilation without publishing its output", async () => {
    const work = await mkdtemp(`${tmpdir()}/mds-bundle-test-`);
    roots.push(work);
    const build = vi.fn(async () => {}).mockRejectedValueOnce(new Error("Broken scene"));
    const bundles = new PreviewBundles(work, "http://127.0.0.1:3101/cap", build);
    await expect(bundles.prepare(video)).rejects.toThrow("Broken scene");
    await expect(bundles.prepare(video)).resolves.toContain("/bundle/");
    expect(build).toHaveBeenCalledTimes(2);
  });
});
