import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { cost, type GenerationKey, wavDurationSeconds } from "../../shared/index.js";
import { readUsage } from "../../spending/index.js";
import type { SoundEffectLibrary, SoundEffectReceipt } from "../application/ports/sound-effect-library.js";
import { SoundEffectError } from "../application/use-cases/generate-sound-effect.js";

const segments = ["library", "sfx", "generated"] as const;
const receiptSchema = z.strictObject({
  callId: z.uuid(),
  actualCost: z.int().nonnegative(),
  usage: z.strictObject({ credits: z.int().nonnegative(), seconds: z.number().positive() }),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const blocked = () => new SoundEffectError("forbidden", "Generated sound effects must use ordinary files inside the project.");

export class NodeSoundEffectLibrary implements SoundEffectLibrary {
  constructor(private readonly project: string) {}

  private async directory(components: readonly string[], create = false) {
    let path = await realpath(this.project);
    for (const component of components) {
      path = join(path, component);
      if (create) await mkdir(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!info) return;
      if (!info.isDirectory()) throw blocked();
    }
    return path;
  }

  async read(key: GenerationKey) {
    const directory = await this.directory([...segments, key]);
    if (!directory) return;
    try {
      const audio = await readArtifact(join(directory, "effect.wav"), 4 * 1024 * 1024);
      const record = await readArtifact(join(directory, "receipt.json"), 2048);
      const receipt = receiptSchema.parse(JSON.parse(record.toString("utf8")));
      if (receipt.sha256 !== sha256(audio)) throw new Error("Audio digest mismatch.");
      return {
        callId: receipt.callId,
        actualCost: cost(receipt.actualCost),
        usage: readUsage(receipt.usage),
        durationSeconds: wavDurationSeconds(audio),
        path: [...segments, key, "effect.wav"].join("/"),
      };
    } catch (error) {
      if (error instanceof SoundEffectError) throw error;
      throw new SoundEffectError("check-failed", "The generated sound effect cache entry is invalid.");
    }
  }

  async publish(key: GenerationKey, audio: Uint8Array, receipt: SoundEffectReceipt) {
    const directory = await this.directory(segments, true);
    if (!directory) throw blocked();
    const staging = await mkdtemp(join(directory, ".effect-"));
    try {
      wavDurationSeconds(audio);
      await writeFile(join(staging, "effect.wav"), audio, { flag: "wx", flush: true });
      await writeFile(join(staging, "receipt.json"), JSON.stringify(
        receiptSchema.parse({ ...receipt, sha256: sha256(audio) }),
      ), { flag: "wx", flush: true });
      await rename(staging, join(directory, key));
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    const published = await this.read(key);
    if (!published) throw blocked();
    return published;
  }
}

async function readArtifact(path: string, limit: number) {
  if (!(await lstat(path)).isFile()) throw blocked();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) throw blocked();
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== info.size) throw blocked();
    return bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}
