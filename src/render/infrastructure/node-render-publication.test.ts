import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RenderJobQueue } from "../application/render-job-queue.js";
import { NodeRenderArtifacts } from "./node-render-artifacts.js";
import { NodeRenderPublication } from "./node-render-publication.js";

const media = "videos/demo/out/demo.mp4";
const receipt = "videos/demo/render-receipts/demo.mp4.json";
const settings = "videos/demo/video.json";
const original = Buffer.of(0, 13, 10, 4);
const replacement = Buffer.of(9, 0, 13, 10);
const concurrent = Buffer.of(3, 10, 0, 13);
const fsError = Object.assign(new Error("Private filesystem detail"), { code: "EACCES" });

vi.mock(import("node:fs/promises"), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, copyFile: vi.fn(actual.copyFile), link: vi.fn(actual.link), rename: vi.fn(actual.rename) };
});

describe("guarded render publication", () => {
  let temp: string;
  let root: string;
  let stage: string;
  const artifacts = new NodeRenderArtifacts();
  const publisher = new NodeRenderPublication(artifacts);
  const read = (path: string) => fs.readFile(join(root, path));
  async function write(path: string, bytes: Buffer | string) {
    await fs.mkdir(dirname(join(root, path)), { recursive: true });
    await fs.writeFile(join(root, path), bytes);
  }
  async function saveFormat(codec: "h264" | "gif") {
    await write(settings, JSON.stringify({
      $schema: "video", title: "Demo", render: { codec }, format: { width: 1920, height: 1080 }, fps: 30,
    }));
  }
  async function staged() {
    return { path: stage, fingerprint: await artifacts.fingerprint(root, "demo"), sources: { paths: ["shared.tsx"], readStartedAt: Date.now() } };
  }
  async function recordOriginal() {
    await write(media, original);
    const { fingerprint, sources } = await staged();
    if (fingerprint === null) throw new Error("Missing test fingerprint");
    await artifacts.record(root, media, fingerprint, sources);
    return read(receipt);
  }
  async function expectNoStaging() {
    for (const target of [media, receipt]) {
      const entries = await fs.readdir(join(root, dirname(target))).catch(() => []);
      expect(entries.filter((name) => name.startsWith(".render-"))).toEqual([]);
    }
  }

  beforeEach(async () => {
    temp = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "mds-render-publication-")));
    root = join(temp, "project");
    stage = join(temp, "worker.mp4");
    await saveFormat("h264");
    await write("shared.tsx", "export const Scene = () => null;");
    await fs.writeFile(stage, replacement);
  });

  afterEach(async () => {
    vi.resetAllMocks();
    await fs.rm(temp, { force: true, recursive: true });
  });

  it.each(["absent", "media only", "receipt only", "both"])("publishes matching media and receipt with %s initially", async (existing) => {
    if (existing === "media only") await write(media, original);
    if (existing === "receipt only") await write(receipt, original);
    if (existing === "both") await recordOriginal();

    const expected = await publisher.prepare(root, "demo");
    expect(expected.media.revision !== null).toBe(existing === "media only" || existing === "both");
    expect(expected.receipt.revision !== null).toBe(existing === "receipt only" || existing === "both");
    await expect(publisher.publish(root, expected, await staged())).resolves.toBe(media);

    expect(await read(media)).toEqual(replacement);
    await expect(artifacts.find(root, "demo", "mp4")).resolves.toEqual({ verified: true, matches: true });
    await write("shared.tsx", "export const Scene = () => 1;");
    await expect(artifacts.find(root, "demo", "mp4")).resolves.toEqual({ verified: true, matches: false });
    await expectNoStaging();
  });

  it.each([media, receipt])("preserves both files when %s changes after preparation", async (changed) => {
    const oldReceipt = await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    await write(changed, concurrent);

    await expect(publisher.publish(root, expected, await staged())).rejects.toThrow();
    expect(await read(media)).toEqual(changed === media ? concurrent : original);
    expect(await read(receipt)).toEqual(changed === receipt ? concurrent : oldReceipt);
    await expectNoStaging();
  });

  it.each([media, receipt])("preserves a file created at the expected-absent %s during staging", async (target) => {
    const expected = await publisher.prepare(root, "demo");
    const { copyFile } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.copyFile).mockImplementationOnce(async (...args) => {
      await copyFile(...args);
      await write(target, concurrent);
    });

    await expect(publisher.publish(root, expected, await staged())).rejects.toThrow();
    expect(await read(target)).toEqual(concurrent);
    await expect(read(target === media ? receipt : media)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it("preserves the file that wins exclusive media creation", async () => {
    const expected = await publisher.prepare(root, "demo");
    const { link } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.link).mockImplementationOnce(async (source, target) => {
      await write(media, concurrent);
      await link(source, target);
    });

    await expect(publisher.publish(root, expected, await staged())).rejects.toThrow();
    expect(await read(media)).toEqual(concurrent);
    await expect(read(receipt)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it("fails safely when the filesystem cannot publish media by hard link", async () => {
    const expected = await publisher.prepare(root, "demo");
    vi.mocked(fs.link).mockRejectedValueOnce(Object.assign(new Error("unsupported"), { code: "ENOTSUP" }));

    await expect(publisher.publish(root, expected, await staged())).rejects.toThrow();
    await expect(read(media)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it("refuses publication when the saved format changes", async () => {
    const oldReceipt = await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    await saveFormat("gif");

    await expect(publisher.publish(root, expected, await staged())).rejects.toThrow();
    expect(await read(media)).toEqual(original);
    expect(await read(receipt)).toEqual(oldReceipt);
    await expect(read("videos/demo/out/demo.gif")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("uses the saved GIF format for both final paths", async () => {
    await saveFormat("gif");
    const expected = await publisher.prepare(root, "demo");

    await expect(publisher.publish(root, expected, await staged())).resolves.toBe("videos/demo/out/demo.gif");
    expect(await read("videos/demo/out/demo.gif")).toEqual(replacement);
    await expect(artifacts.find(root, "demo", "gif")).resolves.toEqual({ verified: true, matches: true });
  });

  it("refuses a slug with traversal", async () => {
    await expect(publisher.prepare(root, "../outside")).rejects.toThrow();
    await expect(fs.readdir(join(root, "videos/demo"))).resolves.toEqual(["video.json"]);
  });

  it.each(["videos", "videos/demo", settings, dirname(media), dirname(receipt), media, receipt])(
    "refuses a symlink at %s",
    async (path) => {
      await recordOriginal();
      const expected = await publisher.prepare(root, "demo");
      const outside = join(temp, "outside");
      await fs.rename(join(root, path), outside);
      await fs.symlink(outside, join(root, path));
      const outsideMedia = media === path || media.startsWith(`${path}/`) ? join(outside, media.slice(path.length)) : join(root, media);
      const outsideReceipt = receipt === path || receipt.startsWith(`${path}/`) ? join(outside, receipt.slice(path.length)) : join(root, receipt);
      const oldReceipt = await fs.readFile(outsideReceipt);

      await expect(publisher.prepare(root, "demo")).rejects.toThrow();
      await expect(publisher.publish(root, expected, await staged())).rejects.toThrow();
      expect(await fs.readFile(outsideMedia)).toEqual(original);
      expect(await fs.readFile(outsideReceipt)).toEqual(oldReceipt);
      expect(await fs.readlink(join(root, path))).toBe(outside);
    },
  );

  it("refuses publication after an output directory is replaced with identical files", async () => {
    await write(media, original);
    const expected = await publisher.prepare(root, "demo");
    await fs.rename(join(root, dirname(media)), join(root, "previous-out"));
    await write(media, original);

    await expect(publisher.publish(root, expected, await staged())).rejects.toThrow("The render targets could not be verified.");
    expect(await read(media)).toEqual(original);
  });

  it.each([true, false])("restores the prior receipt after a failed commit only if valid (%s)", async (valid) => {
    const oldReceipt = await recordOriginal();
    if (!valid) await write("shared.tsx", "export const Scene = () => 1;");
    const expected = await publisher.prepare(root, "demo");
    const { rename } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.rename).mockImplementationOnce(rename).mockRejectedValueOnce(fsError);

    await expect(publisher.publish(root, expected, await staged())).rejects.toThrow();
    expect(await read(media)).toEqual(original);
    if (valid) expect(await read(receipt)).toEqual(oldReceipt);
    else await expect(read(receipt)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it("rechecks the media after moving the old receipt aside", async () => {
    await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    const { rename } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.rename).mockImplementationOnce(async (...args) => {
      await rename(...args);
      await write(media, concurrent);
    });

    await expect(publisher.publish(root, expected, await staged())).rejects.toThrow();
    expect(await read(media)).toEqual(concurrent);
    await expect(read(receipt)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it("reports successfully committed media when the new receipt cannot be published", async () => {
    await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    vi.mocked(fs.link).mockRejectedValueOnce(fsError);

    await expect(publisher.publish(root, expected, await staged())).resolves.toBe(media);
    expect(await read(media)).toEqual(replacement);
    await expect(read(receipt)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it("publishes media without a receipt when a render input changed while the worker was running", async () => {
    await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    const output = await staged();
    await write("theme/custom.css", "body { color: red }");

    await expect(publisher.publish(root, expected, output)).resolves.toBe(media);
    expect(await read(media)).toEqual(replacement);
    await expect(read(receipt)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it.each([true, false])("resolves the race with cancellation before publication (%s)", async (cancelFirst) => {
    const oldReceipt = await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    const output = await staged();
    const queue = new RenderJobQueue(root, { id: () => "launch", renderer: {
      async render({ beginPublication, signal }) {
        try {
          if (cancelFirst) queue.cancel("launch:1");
          if (!beginPublication()) throw signal.reason;
          queue.cancel("launch:1");
          return await publisher.publish(root, expected, output);
        } finally {
          await fs.rm(stage);
        }
      },
    } }, { queued: 1, recent: 1 });

    queue.enqueue(media);
    await vi.waitFor(() => expect(queue.snapshot().recent[0]?.state).toBe(cancelFirst ? "canceled" : "complete"));
    expect(await read(media)).toEqual(cancelFirst ? original : replacement);
    if (cancelFirst) expect(await read(receipt)).toEqual(oldReceipt);
    await expect(fs.stat(stage)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });
});
