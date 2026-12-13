import { createHash } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, realpath, rename, rmdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { videoFileSchema } from "../../project/index.js";
import type { RenderArtifacts } from "../application/ports/render-artifacts.js";
import { RenderJobError } from "../application/ports/render-job-renderer.js";
import type { RenderPublication, RenderPublicationResult, StagedRender } from "../application/ports/render-publication.js";
import { compositionIdPattern } from "../application/use-cases/prepare-video-compositions.js";
import { renderOutputName, renderReceiptPath } from "../domain/render-fingerprint.js";
import type { RenderPublicationExpectation, RenderTargetExpectation } from "../domain/render-job.js";
import {
  canRestoreRenderReceipt, inspectRenderFile, maxRenderMediaBytes, renderFileStat, renderReceiptContents, sameRenderFile,
} from "./node-render-artifacts.js";
import { maxDocumentBytes, readDocument } from "./node-video-files.js";
import { publishFile } from "./publish-file.js";

function changed(): never {
  throw new RenderJobError("The render targets could not be verified. Start a new render.");
}

function statIfPresent(path: string) {
  return lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}

async function directoryIdentity(path: string, privateDirectory = false) {
  const entry = await statIfPresent(path);
  if (!entry) return null;
  if (!entry.isDirectory() || (privateDirectory && (entry.mode & 0o777n) !== 0o700n)) changed();
  return `${entry.dev}:${entry.ino}:${entry.birthtimeNs}`;
}

async function parentIdentities(root: string, path: string) {
  if (await realpath(root) !== root) changed();
  const segments = dirname(path).split("/");
  let parent = root;
  const identities = [await directoryIdentity(root)];
  for (const [index, segment] of segments.entries()) {
    parent = join(parent, segment);
    const identity = await directoryIdentity(parent);
    if (identity === null && index < segments.length - 1) changed();
    identities.push(identity);
  }
  return Object.freeze(identities);
}

async function checkParents(root: string, { path, parents }: RenderTargetExpectation) {
  if ((await parentIdentities(root, path)).join("/") !== parents.join("/")) changed();
}

async function snapshot(root: string, path: string, limit: number) {
  const parents = await parentIdentities(root, path);
  const file = await inspectRenderFile(join(root, path), limit);
  const target = Object.freeze({ path, parents, revision: file?.digest ?? null });
  await checkParents(root, target);
  return { target, file };
}

async function checkTarget(root: string, target: RenderTargetExpectation, limit: number) {
  const { target: current, file } = await snapshot(root, target.path, limit);
  if (current.revision !== target.revision || current.parents.join("/") !== target.parents.join("/")) changed();
  return file;
}

async function fixedPaths(root: string, slug: string) {
  if (!compositionIdPattern.test(slug)) changed();
  const video = `videos/${slug}`;
  const path = `${video}/video.json`;
  const parents = await parentIdentities(root, path);
  const settings = videoFileSchema.parse(JSON.parse(await readDocument(join(root, path)) ?? "null"));
  await checkParents(root, { path, parents, revision: null });
  const name = renderOutputName(slug, 1, settings.render.codec === "gif" ? "gif" : "mp4");
  return { media: `${video}/out/${name}`, receipt: `${video}/${renderReceiptPath(name)}` };
}

async function checkFormat(root: string, expected: RenderPublicationExpectation) {
  const current = await fixedPaths(root, expected.videoSlug);
  if (current.media !== expected.media.path || current.receipt !== expected.receipt.path) changed();
}

async function ensureParent(root: string, target: RenderTargetExpectation) {
  await checkParents(root, target);
  if (target.parents.at(-1) !== null) return target;
  await mkdir(join(root, dirname(target.path)));
  const parents = await parentIdentities(root, target.path);
  if (parents.at(-1) === null || parents.slice(0, -1).join("/") !== target.parents.slice(0, -1).join("/")) changed();
  return { ...target, parents };
}

async function stageFor(root: string, target: RenderTargetExpectation, filename: string) {
  await checkParents(root, target);
  const path = await mkdtemp(join(root, dirname(target.path), ".render-"));
  const file = join(path, filename);
  const identity = await directoryIdentity(path, true).catch(() => null);
  let owned: BigIntStats | undefined;
  const check = async () => {
    await checkParents(root, target);
    if (identity === null || identity !== await directoryIdentity(path, true)) changed();
  };
  const owns = (entry: BigIntStats) => owned !== undefined && entry.isFile() &&
    entry.dev === owned.dev && entry.ino === owned.ino && entry.birthtimeNs === owned.birthtimeNs;
  return {
    file,
    check,
    owns,
    track(stat: BigIntStats) {
      owned = stat;
    },
    async create() {
      await check();
      const handle = await open(file, "wx", 0o600);
      try {
        owned = await handle.stat({ bigint: true });
        return handle;
      } catch (error) {
        await handle.close();
        throw error;
      }
    },
    async remove() {
      await check();
      if (owned) {
        const entry = await statIfPresent(file);
        if (entry && owns(entry)) await unlink(file);
      }
      await check();
      await rmdir(path);
    },
  };
}

type PublicationStage = Awaited<ReturnType<typeof stageFor>>;

async function removeStage(stage?: PublicationStage) {
  return !stage || await stage.remove().then(() => true, () => false);
}

async function copyMedia(source: string, expected: BigIntStats, stage: PublicationStage) {
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const hash = createHash("sha256");
  try {
    if (!sameRenderFile(await file.stat({ bigint: true }), expected)) changed();
    const output = await stage.create();
    try {
      await pipeline(
        file.createReadStream({ start: 0, end: maxRenderMediaBytes - 1, autoClose: false }),
        async function* (chunks) {
          for await (const chunk of chunks) {
            hash.update(chunk);
            yield chunk;
          }
        },
        output.createWriteStream({ flush: true }),
      );
    } finally {
      await output.close();
    }
    if (!sameRenderFile(await renderFileStat(source), expected)) changed();
    return hash.digest("hex");
  } finally {
    await file.close();
  }
}

export class NodeRenderPublication implements RenderPublication {
  constructor(private readonly artifacts: Pick<RenderArtifacts, "fingerprint">) {}

  async prepare(root: string, videoSlug: string): Promise<RenderPublicationExpectation> {
    try {
      const paths = await fixedPaths(root, videoSlug);
      const { target: media } = await snapshot(root, paths.media, maxRenderMediaBytes);
      const { target: receipt } = await snapshot(root, paths.receipt, maxDocumentBytes);
      return Object.freeze({ videoSlug, media, receipt });
    } catch {
      return changed();
    }
  }

  async publish(root: string, expected: RenderPublicationExpectation, staged: StagedRender): Promise<RenderPublicationResult> {
    try {
      return await this.commit(root, expected, staged);
    } catch {
      return changed();
    }
  }

  async verify(root: string, expected: RenderPublicationExpectation): Promise<void> {
    try {
      await checkFormat(root, expected);
      await checkTarget(root, expected.receipt, maxDocumentBytes);
      await checkTarget(root, expected.media, maxRenderMediaBytes);
    } catch {
      changed();
    }
  }

  private async commit(root: string, expected: RenderPublicationExpectation, staged: StagedRender): Promise<RenderPublicationResult> {
    const { videoSlug, receipt } = expected;
    await this.verify(root, expected);
    const source = await renderFileStat(staged.path);
    if (!source || source.size > maxRenderMediaBytes) changed();

    const media = await ensureParent(root, expected.media);
    const destination = join(root, media.path);
    let mediaStage: PublicationStage | undefined;
    let receiptStage: PublicationStage | undefined;
    let previous: string | undefined;
    let verifiedBackup: Awaited<ReturnType<typeof inspectRenderFile>> = null;
    let published: RenderTargetExpectation | undefined;
    const emptyReceipt = { ...receipt, revision: null };
    try {
      mediaStage = await stageFor(root, media, "media");
      const pending = mediaStage.file;
      const digest = await copyMedia(staged.path, source, mediaStage);
      await mediaStage.check();
      const verifiedMedia = await inspectRenderFile(pending, maxRenderMediaBytes);
      if (verifiedMedia?.digest !== digest || !mediaStage.owns(verifiedMedia.stat)) changed();
      if (receipt.revision !== null) receiptStage = await stageFor(root, receipt, "previous");

      await checkFormat(root, expected);
      if (receiptStage) {
        const backup = receiptStage.file;
        await checkTarget(root, media, maxRenderMediaBytes);
        const original = await checkTarget(root, receipt, maxDocumentBytes);
        if (!original) changed();
        await receiptStage.check();
        await rename(join(root, receipt.path), backup);
        previous = backup;
        await receiptStage.check();
        const moved = await inspectRenderFile(backup, maxDocumentBytes);
        if (moved?.digest !== original.digest || !sameRenderFile(moved.stat, original.stat, true)) changed();
        receiptStage.track(moved.stat);
        verifiedBackup = moved;
        await checkFormat(root, expected);
      }
      await checkTarget(root, media, maxRenderMediaBytes);
      await checkTarget(root, emptyReceipt, maxDocumentBytes);
      if (receiptStage && previous && verifiedBackup) {
        await receiptStage.check();
        if (!sameRenderFile(await renderFileStat(previous), verifiedBackup.stat)) changed();
      }
      await mediaStage.check();
      if (!sameRenderFile(await renderFileStat(pending), verifiedMedia.stat)) changed();
      if (media.revision === null) await publishFile(pending, destination, { copyFallback: false });
      else await rename(pending, destination);
      published = { ...media, revision: verifiedMedia.digest };
    } catch {
      if (receiptStage && previous && verifiedBackup) {
        const restored = await this.restore(root, videoSlug, media, emptyReceipt, receiptStage, previous, verifiedBackup)
          .catch(() => false);
        if (restored) previous = undefined;
      }
    }
    // Drop the temporary name before verifying exclusively linked media for the receipt.
    const mediaClean = await removeStage(mediaStage);
    const backupClean = (published !== undefined || previous === undefined) && await removeStage(receiptStage);
    const receiptClean = !published || await this.record(root, videoSlug, published, emptyReceipt, staged).catch(() => true);
    if (!mediaClean || !backupClean || !receiptClean) return { status: "cleanup-uncertain", output: published?.path ?? null };
    if (!published) changed();
    return { status: "published", output: published.path };
  }

  private async restore(
    root: string, slug: string, media: RenderTargetExpectation, receipt: RenderTargetExpectation,
    stage: PublicationStage, previous: string, verified: NonNullable<Awaited<ReturnType<typeof inspectRenderFile>>>,
  ) {
    const inputs = await this.artifacts.fingerprint(root, slug);
    await stage.check();
    if (!(await canRestoreRenderReceipt(root, media.path, previous, inputs, media.revision, verified.digest))) return false;
    await checkTarget(root, media, maxRenderMediaBytes);
    await checkTarget(root, receipt, maxDocumentBytes);
    await stage.check();
    if (!sameRenderFile(await renderFileStat(previous), verified.stat)) return false;
    await publishFile(previous, join(root, receipt.path), { copyFallback: false });
    return true;
  }

  private async record(root: string, slug: string, media: RenderTargetExpectation, receipt: RenderTargetExpectation, staged: StagedRender) {
    if (staged.fingerprint === null || media.revision === null) return true;
    const contents = await renderReceiptContents(root, media.path, staged.fingerprint, staged.sources, media.revision);
    if (!contents || staged.fingerprint !== await this.artifacts.fingerprint(root, slug)) return true;
    const target = await ensureParent(root, receipt);
    const stage = await stageFor(root, target, "receipt");
    try {
      const pending = stage.file;
      const handle = await stage.create();
      try {
        await handle.writeFile(contents);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await stage.check();
      const verified = await inspectRenderFile(pending, maxDocumentBytes);
      if (verified?.digest !== createHash("sha256").update(contents).digest("hex") || !stage.owns(verified.stat)) changed();
      await checkTarget(root, media, maxRenderMediaBytes);
      await checkTarget(root, target, maxDocumentBytes);
      await stage.check();
      if (!sameRenderFile(await renderFileStat(pending), verified.stat)) changed();
      await publishFile(pending, join(root, target.path), { copyFallback: false });
    } catch {
      // Receipt failure does not undo committed media.
    }
    return removeStage(stage);
  }
}
