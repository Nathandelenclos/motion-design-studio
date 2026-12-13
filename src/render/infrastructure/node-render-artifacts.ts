import { createHash, randomUUID } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { alignmentReceiptDirectory, alignmentReceiptPath } from "../../narration/index.js";
import { readGenerationKey } from "../../shared/index.js";
import { z } from "zod";
import { musicFitFilePattern } from "../../music/index.js";
import { videoFileSchema } from "../../project/index.js";
import type { RenderArtifacts } from "../application/ports/render-artifacts.js";
import { renderAssetPaths, renderOutputIndex, renderReceiptDirectory, renderReceiptPath } from "../domain/render-fingerprint.js";
import { maxDocumentBytes, readDocument } from "./node-video-files.js";
import { publishFile } from "./publish-file.js";

const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const maxEntries = 4096;
const maxFingerprintBytes = 2 * 1024 ** 3;
export const maxRenderMediaBytes = 2 * 1024 ** 3;
const textInputs = /\.(?:[cm]?[jt]s|[jt]sx|jsonc?|ya?ml|toml|css|scss|less|html?|svg|mdx?|txt|csv|xml|gltf|glsl|vert|frag|wgsl|lock)$/i;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const sourcePath = z.string().min(1).max(1024).refine((path) =>
  !path.includes("\0") && !/[\\:]/.test(path) && path.split("/").every((part) =>
    part !== "" && part !== "." && part !== ".." && part !== ".git" && !part.startsWith(".env")));
const receiptSchema = z.strictObject({
  version: z.literal(1),
  inputs: digest,
  media: digest,
  imports: z.strictObject({ paths: z.array(sourcePath).max(maxEntries), fingerprint: digest }),
});

function receiptInputs(fingerprint: string, extension: string) {
  // Distinguish normalized MP4s from exports made with the same project before this gain stage.
  return extension === ".mp4"
    ? createHash("sha256").update("motion-design-studio/normalized-mp4/v1\n").update(fingerprint).digest("hex")
    : fingerprint;
}

export async function localEntry(path: string) {
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (entry && ((!entry.isFile() && !entry.isDirectory()) || (await realpath(path)) !== path)) {
    throw new Error("Expected a regular project file or directory.");
  }
  return entry;
}

async function fileDigest(
  path: string, limit: number, normalizeText = false, readStartedAt?: number, expected?: BigIntStats,
) {
  const file = await open(path, readFlags);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > limit || (await realpath(path)) !== path ||
        (expected && !sameRenderFile(before, expected)) ||
        (readStartedAt !== undefined && before.ctimeMs > readStartedAt)) {
      throw new Error("Expected a local render file within the fingerprint limit.");
    }
    const hash = createHash("sha256");
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let textHash = normalizeText && textInputs.test(path) ? createHash("sha256") : undefined;
    let trailingCR = "";
    function addText(chunk?: Buffer) {
      if (!textHash) return;
      try {
        const text = trailingCR + decoder.decode(chunk, { stream: chunk !== undefined });
        trailingCR = chunk !== undefined && text.endsWith("\r") ? "\r" : "";
        textHash.update((trailingCR ? text.slice(0, -1) : text).replaceAll("\r\n", "\n"));
      } catch {
        textHash = undefined;
      }
    }
    let bytes = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      bytes += chunk.length;
      if (bytes > limit) throw new Error("Render file exceeds the fingerprint limit.");
      hash.update(chunk);
      addText(chunk);
    }
    const after = await file.stat({ bigint: true });
    if (before.size !== BigInt(bytes) || before.size !== after.size || before.ctimeNs !== after.ctimeNs) {
      throw new Error("A render file changed while being read.");
    }
    addText();
    return { digest: (textHash ?? hash).digest("hex"), bytes };
  } finally {
    await file.close();
  }
}

async function fingerprintImports(root: string, paths: readonly string[], readStartedAt?: number) {
  const hash = createHash("sha256").update("motion-design-studio/render-imports/v1\n");
  let bytes = 0;
  for (const path of paths) {
    const file = await fileDigest(join(root, path), maxFingerprintBytes - bytes, true, readStartedAt);
    hash.update(JSON.stringify([path, file.digest])).update("\n");
    bytes += file.bytes;
  }
  return hash.digest("hex");
}

async function readReceipt(path: string, revision?: string) {
  try {
    if (!(await localEntry(path))?.isFile()) return null;
    const contents = await readDocument(path);
    if (contents === null || (revision && createHash("sha256").update(contents).digest("hex") !== revision)) return null;
    return receiptSchema.safeParse(JSON.parse(contents)).data ?? null;
  } catch {
    return null;
  }
}

export async function renderFileStat(path: string) {
  const entry = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (entry && (!entry.isFile() || entry.nlink !== 1n || (await realpath(path)) !== path)) {
    throw new Error("Expected an unshared regular render file.");
  }
  return entry;
}

export function sameRenderFile(current: BigIntStats | null, expected: BigIntStats, moved = false) {
  return current?.isFile() && current.nlink === 1n && current.dev === expected.dev && current.ino === expected.ino &&
    current.size === expected.size && current.mtimeNs === expected.mtimeNs && (moved || current.ctimeNs === expected.ctimeNs);
}

export async function inspectRenderFile(path: string, limit: number) {
  const before = await renderFileStat(path);
  if (!before) return null;
  const { digest } = await fileDigest(path, limit, false, undefined, before);
  if (!sameRenderFile(await renderFileStat(path), before)) {
    throw new Error("The render file changed during verification.");
  }
  return { digest, stat: before };
}

async function matchesReceiptInputs(root: string, output: string, receipt: z.infer<typeof receiptSchema>, inputs: string | null) {
  return inputs !== null && receipt.inputs === receiptInputs(inputs, extname(output)) &&
    await fingerprintImports(root, receipt.imports.paths).catch(() => null) === receipt.imports.fingerprint;
}

export async function canRestoreRenderReceipt(
  root: string, output: string, path: string, inputs: string | null, media: string | null, revision: string,
) {
  const receipt = await readReceipt(path, revision);
  return !!receipt && receipt.media === media && await matchesReceiptInputs(root, output, receipt, inputs);
}

export async function renderReceiptContents(
  root: string, output: string, fingerprint: string, sources: Parameters<RenderArtifacts["record"]>[3], mediaDigest?: string,
) {
  const paths = z.array(sourcePath).max(maxEntries).parse([...new Set(sources.paths)].sort());
  const imports = await fingerprintImports(root, paths, sources.readStartedAt);
  const media = mediaDigest ?? (await fileDigest(join(root, output), maxFingerprintBytes)).digest;
  const contents = JSON.stringify({
    version: 1, inputs: receiptInputs(fingerprint, extname(output)), media, imports: { paths, fingerprint: imports },
  });
  if (Buffer.byteLength(contents) < maxDocumentBytes) return `${contents}\n`;
}

export class NodeRenderArtifacts implements RenderArtifacts {
  async hasFile(projectDirectory: string, path: string) {
    const root = await realpath(projectDirectory);
    return (await localEntry(join(root, path)))?.isFile() ?? false;
  }

  async fingerprint(projectDirectory: string, videoSlug: string) {
    try {
      const root = await realpath(projectDirectory);
      const video = `videos/${videoSlug}`;
      const document = videoFileSchema.safeParse(JSON.parse(await readDocument(join(root, video, "video.json")) ?? "null"));
      const fits = new Set(document.data?.musicBeds?.flatMap((bed) => bed.fit ? [bed.fit.file] : []) ?? []);
      const hash = createHash("sha256").update("motion-design-studio/render-inputs/v1\n");
      let entries = 0;
      let bytes = 0;
      async function add(path: string): Promise<void> {
        if (path === alignmentReceiptDirectory(videoSlug)) return;
        if (document.success && musicFitFilePattern.test(path) && !fits.has(path)) return;
        const absolute = join(root, path);
        const entry = await localEntry(absolute);
        if (!entry) return;
        if (++entries > maxEntries) throw new Error("Too many render inputs.");
        if (entry.isDirectory()) {
          for (const name of (await readdir(absolute)).filter((name) => name !== ".DS_Store").sort()) {
            await add(`${path}/${name}`);
          }
          return;
        }
        const content = await fileDigest(absolute, maxFingerprintBytes - bytes, true);
        bytes += content.bytes;
        hash.update(JSON.stringify([path, content.digest])).update("\n");
        if (path.startsWith(`${video}/audio/`) && /^narration-[a-z0-9-]+\.wav$/.test(basename(path))) {
          await add(alignmentReceiptPath(videoSlug, readGenerationKey(content.digest)));
        }
      }

      for (const path of [
        "package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb",
        "theme", `${video}/video.json`, `${video}/script.json`, `${video}/scenes`, `${video}/physics`,
        ...renderAssetPaths(videoSlug),
      ]) await add(path);
      return hash.digest("hex");
    } catch {
      return null;
    }
  }

  async find(projectDirectory: string, videoSlug: string, extension: "mp4" | "gif") {
    const root = await realpath(projectDirectory);
    const directory = join(root, "videos", videoSlug);
    const out = join(directory, "out");
    if (!(await localEntry(out))?.isDirectory()) return;
    const files = (await readdir(out, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && renderOutputIndex(entry.name, videoSlug, extension));
    if (files.length === 0) return;
    let inputs: string | null | undefined;
    let verified = false;
    for (const { name } of files.slice(0, maxEntries)) {
      const receipt = await readReceipt(join(directory, renderReceiptPath(name)));
      if (!receipt) continue;
      verified = true;
      if (inputs === undefined) inputs = await this.fingerprint(root, videoSlug);
      if (!(await matchesReceiptInputs(root, name, receipt, inputs))) continue;
      const media = await fileDigest(join(out, name), maxFingerprintBytes).catch(() => null);
      if (media?.digest === receipt.media) return { verified: true, matches: true };
    }
    return { verified, matches: false };
  }

  async record(...[projectDirectory, output, fingerprint, sources]: Parameters<RenderArtifacts["record"]>) {
    const root = await realpath(projectDirectory);
    const video = join(root, "videos", output.split("/")[1]);
    const directory = join(video, renderReceiptDirectory);
    if (!(await localEntry(video))?.isDirectory()) return;
    await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await localEntry(directory))?.isDirectory()) return;
    const receipt = await renderReceiptContents(root, output, fingerprint, sources);
    if (!receipt) return;
    const stage = join(directory, `.${randomUUID()}.tmp`);
    try {
      await writeFile(stage, receipt, { flag: "wx" });
      await publishFile(stage, join(video, renderReceiptPath(basename(output))));
    } finally {
      await rm(stage, { force: true });
    }
  }
}
