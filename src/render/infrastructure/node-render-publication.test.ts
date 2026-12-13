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

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual, link: vi.fn(actual.link), mkdtemp: vi.fn(actual.mkdtemp), rename: vi.fn(actual.rename),
    rmdir: vi.fn(actual.rmdir),
  };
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
    for (const target of [expected.media, expected.receipt]) {
      if (target.revision !== null) await fs.chmod(join(root, target.path), 0o600);
    }
    await expect(publisher.publish(root, expected, await staged())).resolves.toEqual({ status: "published", output: media });

    expect(await read(media)).toEqual(replacement);
    expect((await fs.stat(join(root, media))).mode & 0o777).toBe(0o600);
    expect((await fs.stat(join(root, receipt))).mode & 0o777).toBe(0o600);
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

  it("returns a safe error when verification encounters invalid video settings", async () => {
    const expected = await publisher.prepare(root, "demo");
    await write(settings, "invalid settings");

    await expect(publisher.verify(root, expected)).rejects.toThrow("The render targets could not be verified. Start a new render.");
  });

  it.each([media, receipt])("preserves a file created at the expected-absent %s during staging", async (target) => {
    const expected = await publisher.prepare(root, "demo");
    const { mkdtemp } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.mkdtemp).mockImplementationOnce(async (prefix) => {
      const directory = await mkdtemp(prefix);
      await write(target, concurrent);
      return directory;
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

  it("fails safely when the filesystem cannot create the export exclusively", async () => {
    const expected = await publisher.prepare(root, "demo");
    vi.mocked(fs.link).mockRejectedValueOnce(Object.assign(new Error("unsupported"), { code: "ENOTSUP" }));

    await expect(publisher.publish(root, expected, await staged())).rejects.toThrow();
    await expect(read(media)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it("refuses a staged render that is a directory", async () => {
    const expected = await publisher.prepare(root, "demo");
    await expect(publisher.publish(root, expected, { ...await staged(), path: temp })).rejects.toThrow();
    await expect(fs.stat(join(root, dirname(media)))).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it("preserves a file that already occupies the staged media path", async () => {
    const expected = await publisher.prepare(root, "demo");
    const { mkdtemp } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.mkdtemp).mockImplementationOnce(async (prefix) => {
      const directory = await mkdtemp(prefix);
      await fs.writeFile(join(directory, "media"), replacement.subarray(0, 1));
      return directory;
    });

    await expect(publisher.publish(root, expected, await staged()))
      .resolves.toEqual({ status: "cleanup-uncertain", output: null });
    await expect(read(media)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(read(receipt)).rejects.toMatchObject({ code: "ENOENT" });
    const [directory] = await fs.readdir(join(root, dirname(media)));
    await expect(read(join(dirname(media), directory, "media"))).resolves.toEqual(replacement.subarray(0, 1));
  });

  it.each([media, receipt])("refuses a multiply linked target at %s", async (path) => {
    await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    await fs.link(join(root, path), join(temp, "alias"));

    await expect(publisher.prepare(root, "demo")).rejects.toThrow();
    await expect(publisher.publish(root, expected, await staged())).rejects.toThrow();
    await expectNoStaging();
  });

  it.each(["media", "receipt"])("refuses %s beyond its publication limit", async (target) => {
    await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    const path = target === "media" ? stage : join(root, receipt);
    const limit = target === "media" ? 2 * 1024 ** 3 : 1024 ** 2;
    await fs.truncate(path, limit + 1);

    await expect(publisher.publish(root, expected, await staged())).rejects.toThrow();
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

    await expect(publisher.publish(root, expected, await staged()))
      .resolves.toEqual({ status: "published", output: "videos/demo/out/demo.gif" });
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

    const publication = publisher.publish(root, expected, await staged());
    if (valid) await expect(publication).rejects.toThrow();
    else await expect(publication).resolves.toEqual({ status: "cleanup-uncertain", output: null });
    expect(await read(media)).toEqual(original);
    if (valid) expect(await read(receipt)).toEqual(oldReceipt);
    else {
      await expect(read(receipt)).rejects.toMatchObject({ code: "ENOENT" });
      await expectBackup(oldReceipt);
    }
    if (valid) await expectNoStaging();
  });

  it("rechecks the media after moving the old receipt aside", async () => {
    const oldReceipt = await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    const { rename } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.rename).mockImplementationOnce(async (...args) => {
      await rename(...args);
      await write(media, concurrent);
    });

    await expect(publisher.publish(root, expected, await staged()))
      .resolves.toEqual({ status: "cleanup-uncertain", output: null });
    expect(await read(media)).toEqual(concurrent);
    await expect(read(receipt)).rejects.toMatchObject({ code: "ENOENT" });
    await expectBackup(oldReceipt);
  });

  async function expectBackup(contents: Buffer) {
    const directory = dirname(receipt);
    const backups = (await fs.readdir(join(root, directory))).filter((name) => name.startsWith(".render-"));
    expect(backups).toHaveLength(1);
    expect(await read(join(directory, backups[0], "previous"))).toEqual(contents);
  }

  it("retains the moved receipt when it differs from the verified receipt", async () => {
    await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    const { rename } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.rename).mockImplementationOnce(async (source, destination) => {
      await fs.writeFile(source, concurrent);
      await rename(source, destination);
    });

    await expect(publisher.publish(root, expected, await staged()))
      .resolves.toEqual({ status: "cleanup-uncertain", output: null });
    expect(await read(media)).toEqual(original);
    await expectBackup(concurrent);
  });

  it("reports staging cleanup uncertainty after committing media", async () => {
    const expected = await publisher.prepare(root, "demo");
    vi.mocked(fs.rmdir).mockRejectedValueOnce(fsError);

    await expect(publisher.publish(root, expected, await staged()))
      .resolves.toEqual({ status: "cleanup-uncertain", output: media });
    expect(await read(media)).toEqual(replacement);
  });

  it("retains an unrelated file when cleaning up committed media", async () => {
    const expected = await publisher.prepare(root, "demo");
    const { link } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.link).mockImplementationOnce(async (source, destination) => {
      await link(source, destination);
      await fs.writeFile(join(dirname(String(source)), "other"), concurrent);
    });

    await expect(publisher.publish(root, expected, await staged()))
      .resolves.toEqual({ status: "cleanup-uncertain", output: media });
    expect(await read(media)).toEqual(replacement);
    const directory = (await fs.readdir(join(root, dirname(media)))).find((name) => name.startsWith(".render-"));
    expect(directory).toBeDefined();
    const staging = join(dirname(media), directory ?? "");
    expect(await fs.readdir(join(root, staging))).toEqual(["other"]);
    expect(await read(join(staging, "other"))).toEqual(concurrent);
  });

  it("preserves the backup when its directory is no longer private", async () => {
    const oldReceipt = await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    const { rename } = await vi.importActual<typeof fs>("node:fs/promises");
    vi.mocked(fs.rename).mockImplementationOnce(async (source, destination) => {
      const directory = dirname(String(destination));
      expect((await fs.stat(directory)).mode & 0o777).toBe(0o700);
      await rename(source, destination);
      await fs.chmod(directory, 0o755);
    });

    await expect(publisher.publish(root, expected, await staged()))
      .resolves.toEqual({ status: "cleanup-uncertain", output: null });
    expect(await read(media)).toEqual(original);
    await expectBackup(oldReceipt);
  });

  it("reports successfully committed media when the new receipt cannot be published", async () => {
    await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    vi.mocked(fs.link).mockRejectedValueOnce(fsError);

    await expect(publisher.publish(root, expected, await staged())).resolves.toEqual({ status: "published", output: media });
    expect(await read(media)).toEqual(replacement);
    await expect(read(receipt)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it("publishes media without a receipt when a render input changed while the worker was running", async () => {
    await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    const output = await staged();
    await write("theme/custom.css", "body { color: red }");

    await expect(publisher.publish(root, expected, output)).resolves.toEqual({ status: "published", output: media });
    expect(await read(media)).toEqual(replacement);
    await expect(read(receipt)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it.each([true, false])("resolves the race with cancellation before publication (%s)", async (cancelFirst) => {
    const oldReceipt = await recordOriginal();
    const expected = await publisher.prepare(root, "demo");
    const output = await staged();
    const queue = new RenderJobQueue(root, { publication: publisher, id: () => "launch", renderer: {
      async render({ beginPublication, publish, signal }) {
        try {
          if (cancelFirst) queue.cancel("launch:1");
          if (!beginPublication()) throw signal.reason;
          queue.cancel("launch:1");
          await publish(output);
        } finally {
          await fs.rm(stage);
        }
      },
    } }, { queued: 1, recent: 1 });

    queue.enqueue(expected);
    await vi.waitFor(() => expect(queue.snapshot().recent[0]?.state).toBe(cancelFirst ? "canceled" : "complete"));
    expect(await read(media)).toEqual(cancelFirst ? original : replacement);
    if (cancelFirst) expect(await read(receipt)).toEqual(oldReceipt);
    await expect(fs.stat(stage)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoStaging();
  });

  it("reports uncertain cleanup with the committed output and retains the slot", async () => {
    const expected = await publisher.prepare(root, "demo");
    const output = await staged();
    const queue = new RenderJobQueue(root, { publication: publisher, id: () => "launch", renderer: {
      async render({ beginPublication, publish }) {
        expect(beginPublication()).toBe(true);
        await publish(output);
      },
    } }, { queued: 1, recent: 1 });
    vi.mocked(fs.rmdir).mockRejectedValueOnce(fsError);

    queue.enqueue(expected);
    await vi.waitFor(() => expect(queue.snapshot().rendering?.publication).toEqual({ status: "cleanup-uncertain", output: media }));

    expect(await read(media)).toEqual(replacement);
    expect(queue.enqueue(expected)).toEqual({ ok: false, reason: "duplicate-target" });
    expect(queue.snapshot().recent).toEqual([]);
    vi.useFakeTimers();
    try {
      const shutdown = queue.shutdown();
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(shutdown).resolves.toBe("cleanup-pending");
    } finally {
      vi.useRealTimers();
    }
  });

  it("rechecks the saved format at dispatch before the renderer runs", async () => {
    const expected = await publisher.prepare(root, "demo");
    await saveFormat("gif");
    const renderer = { render: vi.fn() };
    const queue = new RenderJobQueue(root, { publication: publisher, id: () => "launch", renderer }, { queued: 1, recent: 1 });

    queue.enqueue(expected);
    await vi.waitFor(() => expect(queue.snapshot().recent[0]).toMatchObject({ state: "failed", phase: "preparation" }));
    expect(renderer.render).not.toHaveBeenCalled();
    await expect(read(media)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
