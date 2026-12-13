import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { isProjectSlug } from "../../shared/index.js";
import type { BakedPhysicsAsset, PhysicsBakeStatus } from "../application/physics-replay.js";
import type {
  BakeTarget,
  BakeVideoTiming,
  PhysicsBakes,
  PreparedBake,
} from "../application/ports/physics-bakes.js";
import {
  bakeSize,
  MAX_BAKE_BYTES,
  PhysicsBakeError,
  validatePhysicsReplay,
} from "../domain/physics-bake.js";

const MAX_SOURCE_BYTES = 1024 * 1024;
const moduleDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const modulePath = z
  .string()
  .max(240)
  .regex(/^(?:[\w-]+\/)*[\w-]+\.mjs$/);
const simulationSchema = z.strictObject({
  source: modulePath,
  dependencies: z.array(modulePath).max(32).default([]),
  inputs: z.json().default(null),
  seed: z.int().min(0).max(0xffffffff),
  fps: z.int().positive().max(240),
  stepsPerFrame: z.int().min(1).max(16),
  frameCount: z.int().positive(),
});

const digest = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hasCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException)?.code === code;

async function readFileUpTo(path: string, limit: number, kind: "source" | "bake") {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const metadata = await file.stat();
    const { size } = metadata;
    // Use the handle for the read so a replaced path cannot switch the file being inspected.
    if (!metadata.isFile()) {
      throw new PhysicsBakeError("invalid-input", "Physics inputs must be regular files.");
    }
    if (size > limit) {
      throw kind === "bake"
        ? new PhysicsBakeError("oversized-bake", "A physics bake cannot exceed 16 MiB.")
        : new PhysicsBakeError("invalid-input", "A physics source file cannot exceed 1 MiB.");
    }
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== size)
      throw new PhysicsBakeError("check-failed", "A physics file changed while being read.");
    return bytes.subarray(0, size);
  } finally {
    await file.close();
  }
}

async function directoryUnder(root: string, segments: readonly string[]) {
  let path = root;
  for (const segment of segments) {
    path = join(path, segment);
    if (!(await lstat(path)).isDirectory()) {
      throw new PhysicsBakeError(
        "invalid-input",
        "Physics paths must stay inside the video and use real directories.",
      );
    }
  }
  return path;
}

async function readBake(path: string) {
  try {
    return await readFileUpTo(path, MAX_BAKE_BYTES, "bake");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
}

export class NodePhysicsBakes implements PhysicsBakes {
  async prepare(target: BakeTarget): Promise<PreparedBake> {
    const { path, source, bytes } = await this.read(target);
    return { path, source, revision: bytes === null ? null : digest(bytes) };
  }

  async stage(
    projectRoot: string,
    video: BakeVideoTiming,
    destination: string,
  ): Promise<readonly BakedPhysicsAsset[]> {
    const assets: BakedPhysicsAsset[] = [];
    for (const simulation of await this.simulations(projectRoot, video.id)) {
      const { asset, bytes } = await this.replay(projectRoot, video, simulation);
      const output = join(destination, asset.path);
      try {
        await mkdir(dirname(output), { recursive: true });
        await writeFile(output, bytes, { flag: "wx" });
      } catch {
        throw new PhysicsBakeError(
          "invalid-bake",
          `Could not stage physics for videos/${video.id}/physics/${simulation}.json.`,
        );
      }
      assets.push(asset);
    }
    return assets;
  }

  async inspect(projectRoot: string, video: BakeVideoTiming): Promise<PhysicsBakeStatus[]> {
    const status: PhysicsBakeStatus[] = [];
    for (const simulation of await this.simulations(projectRoot, video.id)) {
      try {
        await this.replay(projectRoot, video, simulation);
        status.push({ simulation, state: "fresh", reason: "The bake matches the simulation and video timing." });
      } catch (error) {
        if (!(error instanceof PhysicsBakeError)) throw error;
        const validName = isProjectSlug(simulation);
        status.push({
          ...(validName ? { simulation } : {}),
          state: error.code === "missing-bake" ? "missing" : "stale",
          reason: error.message,
        });
      }
    }
    return status;
  }

  private async simulations(projectRoot: string, videoSlug: string) {
    const segments = ["videos", videoSlug, "physics"];
    const files = await directoryUnder(await realpath(projectRoot), segments)
      .then((directory) => readdir(directory))
      .catch((error: unknown) => {
        if (hasCode(error, "ENOENT")) return [];
        throw new PhysicsBakeError("invalid-bake", `Cannot read ${segments.join("/")}.`);
      });
    return files.filter((name) => name.endsWith(".json")).sort().map((file) => file.slice(0, -5));
  }

  private async replay(projectRoot: string, video: BakeVideoTiming, simulation: string) {
    const directory = `videos/${video.id}/physics`;
    if (!isProjectSlug(simulation)) {
      throw new PhysicsBakeError("invalid-bake", `Invalid simulation name in ${directory}.`);
    }
    try {
      const { path, source, bytes } = await this.read({ projectRoot, videoSlug: video.id, simulation });
      validatePhysicsReplay(bytes, path, source, video);
      return { asset: { simulation, path, fingerprint: source.fingerprint }, bytes };
    } catch (error) {
      if (error instanceof PhysicsBakeError) {
        const code = error.code === "invalid-input" ? "invalid-bake" : error.code;
        throw new PhysicsBakeError(code, `${directory}/${simulation}.json: ${error.message}`);
      }
      throw new PhysicsBakeError("invalid-bake", `Could not read physics for ${directory}/${simulation}.json.`);
    }
  }

  private async read(target: BakeTarget) {
    const root = await realpath(target.projectRoot);
    const segments = ["videos", target.videoSlug, "physics"];
    const directory = await directoryUnder(root, segments);
    const file = `${target.simulation}.mdsb`;
    let document: unknown;
    try {
      document = JSON.parse(
        (
          await readFileUpTo(
            join(directory, `${target.simulation}.json`),
            MAX_SOURCE_BYTES,
            "source",
          )
        ).toString("utf8"),
      );
    } catch (error) {
      if (error instanceof SyntaxError)
        throw new PhysicsBakeError("invalid-input", "The physics simulation must be valid JSON.");
      throw error;
    }
    const parsed = simulationSchema.safeParse(document);
    if (!parsed.success)
      throw new PhysicsBakeError(
        "invalid-input",
        "Invalid physics simulation source, inputs or timing.",
      );
    const { source: entry, dependencies, ...settings } = parsed.data;
    bakeSize(settings.frameCount, 1);
    const filenames = [entry, ...dependencies];
    if (new Set(filenames.map((path) => path.toLowerCase())).size !== filenames.length) {
      throw new PhysicsBakeError(
        "invalid-input",
        "The physics source and dependencies must have unique paths.",
      );
    }
    const modules = new Map<string, Uint8Array>();
    for (const filename of filenames.sort()) {
      const directories = filename.split("/").slice(0, -1);
      await directoryUnder(directory, directories);
      const bytes = await readFileUpTo(join(directory, filename), MAX_SOURCE_BYTES, "source");
      let text: string;
      try {
        text = moduleDecoder.decode(bytes);
      } catch {
        throw new PhysicsBakeError("invalid-input", `Physics module ${filename} must use UTF-8.`);
      }
      // Checkouts with core.autocrlf must hash and execute the same source.
      modules.set(filename, Buffer.from(text.replaceAll("\r\n", "\n")));
    }
    const fingerprint = digest(
      JSON.stringify([
        1,
        entry,
        settings,
        Array.from(modules, ([path, bytes]) => [path, digest(bytes)]),
      ]),
    );
    return {
      path: [...segments, file].join("/"),
      bytes: await readBake(join(directory, file)),
      source: { ...settings, entry, modules, fingerprint },
    };
  }

  async save(target: BakeTarget, prepared: PreparedBake, bytes: Uint8Array): Promise<string> {
    const directory = await directoryUnder(await realpath(target.projectRoot), [
      "videos",
      target.videoSlug,
      "physics",
    ]);
    const destination = join(directory, `${target.simulation}.mdsb`);
    const lockPath = `${destination}.lock`;
    const lock = await open(lockPath, "wx", 0o600).catch((error: unknown) => {
      if (hasCode(error, "EEXIST"))
        throw new PhysicsBakeError(
          "conflict",
          `Write locked by ${prepared.path}.lock. If no bake is running, remove the lock and retry.`,
        );
      throw error;
    });
    try {
      const temporary = await mkdtemp(join(directory, ".mds-bake-"));
      try {
        const candidate = join(temporary, "bake");
        await writeFile(candidate, bytes, { flag: "wx" });
        const current = await this.prepare(target);
        if (
          current.revision !== prepared.revision ||
          current.source.fingerprint !== prepared.source.fingerprint
        ) {
          throw new PhysicsBakeError(
            "conflict",
            "The physics bake or its source changed before writing. Run bake again.",
            current.revision,
          );
        }
        if (prepared.revision === null) await link(candidate, destination);
        else await rename(candidate, destination);
        return digest(bytes);
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    } finally {
      await lock.close();
      await rm(lockPath, { force: true });
    }
  }
}
