import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { videoFileSchema } from "../../project/index.js";
import type { RenderArtifacts } from "../application/ports/render-artifacts.js";
import { RenderJobError } from "../application/ports/render-job-renderer.js";
import type {
  RenderPublication, RenderPublicationExpectation, RenderTargetExpectation, StagedRender,
} from "../application/ports/render-publication.js";
import { compositionIdPattern } from "../application/use-cases/prepare-video-compositions.js";
import { renderOutputName, renderReceiptPath } from "../domain/render-fingerprint.js";
import {
  canRestoreRenderReceipt, localEntry, renderFileRevision, renderReceiptContents,
} from "./node-render-artifacts.js";
import { readDocument } from "./node-video-files.js";
import { publishFile } from "./publish-file.js";

function changed(): never {
  throw new RenderJobError("The render targets could not be verified. Start a new render.");
}

async function directoryIdentity(path: string) {
  const entry = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!entry) return null;
  if (!entry.isDirectory()) changed();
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

async function snapshot(root: string, path: string): Promise<RenderTargetExpectation> {
  const parents = await parentIdentities(root, path);
  const target = Object.freeze({ path, parents, revision: await renderFileRevision(join(root, path)) });
  await checkParents(root, target);
  return target;
}

async function checkTarget(root: string, target: RenderTargetExpectation) {
  const current = await snapshot(root, target.path);
  if (current.revision !== target.revision || current.parents.join("/") !== target.parents.join("/")) changed();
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

async function ensureParent(root: string, target: RenderTargetExpectation) {
  await checkParents(root, target);
  if (target.parents.at(-1) !== null) return target;
  await mkdir(join(root, dirname(target.path)));
  const parents = await parentIdentities(root, target.path);
  if (parents.at(-1) === null || parents.slice(0, -1).join("/") !== target.parents.slice(0, -1).join("/")) changed();
  return { ...target, parents };
}

async function stageFor(root: string, target: RenderTargetExpectation) {
  await checkParents(root, target);
  const path = await mkdtemp(join(root, dirname(target.path), ".render-"));
  const identity = await directoryIdentity(path);
  return {
    path,
    async remove() {
      await checkParents(root, target);
      if (identity !== null && identity === await directoryIdentity(path)) {
        await rm(path, { force: true, recursive: true, maxRetries: 2 });
      }
    },
  };
}

export class NodeRenderPublication implements RenderPublication {
  constructor(private readonly artifacts: Pick<RenderArtifacts, "fingerprint">) {}

  async prepare(root: string, videoSlug: string): Promise<RenderPublicationExpectation> {
    try {
      const paths = await fixedPaths(root, videoSlug);
      const media = await snapshot(root, paths.media);
      const receipt = await snapshot(root, paths.receipt);
      return Object.freeze({ videoSlug, media, receipt });
    } catch {
      return changed();
    }
  }

  async publish(root: string, expected: RenderPublicationExpectation, staged: StagedRender) {
    try {
      return await this.commit(root, expected, staged);
    } catch {
      return changed();
    }
  }

  private async commit(root: string, expected: RenderPublicationExpectation, staged: StagedRender) {
    const { videoSlug, receipt } = expected;
    const checkFormat = async () => {
      const current = await fixedPaths(root, videoSlug);
      if (current.media !== expected.media.path || current.receipt !== receipt.path) changed();
    };
    await checkFormat();
    await checkTarget(root, receipt);
    await checkTarget(root, expected.media);
    if (!(await localEntry(staged.path))?.isFile()) changed();

    const media = await ensureParent(root, expected.media);
    const destination = join(root, media.path);
    const pending = join(dirname(destination), `.render-${randomUUID()}.tmp`);
    let mediaStaged = false;
    let receiptStage: Awaited<ReturnType<typeof stageFor>> | undefined;
    let previous: string | undefined;
    const emptyReceipt = { ...receipt, revision: null };
    try {
      await checkParents(root, media);
      await copyFile(staged.path, pending, constants.COPYFILE_EXCL);
      mediaStaged = true;
      const digest = await renderFileRevision(pending);
      if (digest === null) changed();
      if (receipt.revision !== null) receiptStage = await stageFor(root, receipt);

      await checkFormat();
      await checkTarget(root, receipt);
      if (receiptStage) {
        const backup = join(receiptStage.path, "previous");
        await checkTarget(root, media);
        await checkTarget(root, receipt);
        await rename(join(root, receipt.path), backup);
        if (await renderFileRevision(backup) !== receipt.revision) changed();
        previous = backup;
        await checkFormat();
      }
      await checkTarget(root, media);
      await checkTarget(root, emptyReceipt);
      await checkParents(root, media);
      if (media.revision === null) await publishFile(pending, destination, { copyFallback: false });
      else await rename(pending, destination);

      await this.record(root, videoSlug, { ...media, revision: digest }, emptyReceipt, staged).catch(() => undefined);
      return media.path;
    } catch (error) {
      if (previous) await this.restore(root, videoSlug, media, emptyReceipt, previous).catch(() => undefined);
      throw error;
    } finally {
      await receiptStage?.remove().catch(() => undefined);
      if (mediaStaged) {
        await checkParents(root, media).then(() => rm(pending, { force: true })).catch(() => undefined);
      }
    }
  }

  private async restore(root: string, slug: string, media: RenderTargetExpectation, receipt: RenderTargetExpectation, previous: string) {
    const inputs = await this.artifacts.fingerprint(root, slug);
    if (!(await canRestoreRenderReceipt(root, media.path, previous, inputs, media.revision))) return;
    await checkTarget(root, media);
    await checkTarget(root, receipt);
    await publishFile(previous, join(root, receipt.path), { copyFallback: false });
  }

  private async record(root: string, slug: string, media: RenderTargetExpectation, receipt: RenderTargetExpectation, staged: StagedRender) {
    if (staged.fingerprint === null || media.revision === null) return;
    const contents = await renderReceiptContents(root, media.path, staged.fingerprint, staged.sources, media.revision);
    if (!contents || staged.fingerprint !== await this.artifacts.fingerprint(root, slug)) return;
    const target = await ensureParent(root, receipt);
    const stage = await stageFor(root, target);
    try {
      const pending = join(stage.path, "receipt");
      await writeFile(pending, contents, { flag: "wx" });
      await checkTarget(root, media);
      await checkTarget(root, target);
      await publishFile(pending, join(root, target.path), { copyFallback: false });
    } finally {
      await stage.remove();
    }
  }
}
