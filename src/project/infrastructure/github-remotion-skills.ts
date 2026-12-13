import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import type {
  RemotionSkill,
  RemotionSkillsSource,
} from "../application/ports/remotion-skills-source.js";

// The official remotion-dev/skills distribution for Remotion 4.0.549.
const revision = "95b307d6c8b2de01548b5c8f8a1e396c18c83bbd";
const url = `https://codeload.github.com/remotion-dev/skills/tar.gz/${revision}`;
const sha256 = "d8d854701299275e9e450b049fd9e8cd09832e0824058e4beba36a32ac46ff95";
const archiveLimit = 512 * 1024;
const blockSize = 512;

export class GitHubRemotionSkills implements RemotionSkillsSource {
  constructor(
    private readonly fetchArchive: typeof fetch = (url, options) => fetch(url, options),
    private readonly expectedDigest = sha256,
  ) {}

  async load(): Promise<readonly RemotionSkill[] | undefined> {
    try {
      const response = await this.fetchArchive(url, {
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return undefined;
      }
      const archive = await readArchive(response.body);
      if (createHash("sha256").update(archive).digest("hex") !== this.expectedDigest) {
        return undefined;
      }
      return readSkills(gunzipSync(archive, { maxOutputLength: 2 * 1024 * 1024 }));
    } catch {
      return undefined;
    }
  }
}

async function readArchive(body: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = body.getReader();
  const archive = Buffer.alloc(archiveLimit);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return archive.subarray(0, length);
      if (length + value.length > archive.length) {
        await reader.cancel();
        throw new Error("Remotion skills archive exceeds the download limit.");
      }
      archive.set(value, length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

function readSkills(tar: Buffer): RemotionSkill[] {
  const skills = new Map<string, Map<string, Buffer>>();
  // The pinned GitHub archive uses ustar fields for paths and a global PAX record
  // for commit metadata. Go through file records without extracting the archive.
  for (let offset = 0; offset + blockSize <= tar.length; ) {
    const header = tar.subarray(offset, offset + blockSize);
    if (header.every((byte) => byte === 0)) break;
    const size = Number.parseInt(tarField(header, 124, 136), 8);
    const start = offset + blockSize;
    if (!Number.isSafeInteger(size) || size < 0 || start + size > tar.length) {
      throw new Error("Invalid Remotion skills archive.");
    }
    offset = start + Math.ceil(size / blockSize) * blockSize;

    const prefix = tarField(header, 345, 500);
    const name = tarField(header, 0, 100);
    const type = header[156];
    if (start === blockSize && type === 103 && !prefix && name === "pax_global_header") {
      continue;
    }
    const path = prefix ? `${prefix}/${name}` : name;
    const directory = type === 53;
    const [wrapper, root, skill, ...segments] = (directory ? path.replace(/\/$/, "") : path).split("/");
    if (
      wrapper !== `skills-${revision}` ||
      [root, skill, ...segments].some(
        (part) => part !== undefined && (!/^[a-z0-9_.-]+$/i.test(part) || part.endsWith(".")),
      ) ||
      (!directory && type !== 48)
    ) {
      throw new Error("Invalid Remotion skills archive path.");
    }
    if (directory || root !== "skills") continue;
    if (!skill || segments.length === 0) throw new Error("Invalid Remotion skill file.");
    const files = skills.get(skill) ?? new Map<string, Buffer>();
    const relative = segments.join("/");
    if (files.has(relative)) throw new Error("Duplicate Remotion skill file.");
    files.set(relative, tar.subarray(start, start + size));
    skills.set(skill, files);
  }
  if (skills.size === 0 || [...skills.values()].some((files) => !files.has("SKILL.md"))) {
    throw new Error("Remotion skills archive does not contain complete skills.");
  }
  return [...skills].map(([name, files]) => ({ name, files }));
}

function tarField(header: Buffer, start: number, end: number): string {
  return header.toString("utf8", start, end).split("\0", 1)[0];
}
