import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";

export const studioAgentReads = ["script", "status", "costs"] as const;

const allowlistSchema = z.array(z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)).max(64);
const maxAllowlistBytes = 4096;

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export async function resolveMcpProject(directory: string): Promise<string> {
  try {
    const project = await realpath(directory);
    if ((await lstat(join(project, "motion.json"))).isFile()) return project;
  } catch {
    // Filesystem errors can contain private paths.
  }
  throw new Error("Run MCP in a project directory with a regular motion.json.");
}

export async function readMcpAllowlist(project: string, path: string): Promise<string[]> {
  const locationError = "Use an absolute MCP allowlist path outside the project.";
  if (!isAbsolute(path) || isWithin(project, resolve(path))) throw new Error(locationError);

  let canonical: string;
  try {
    canonical = await realpath(path);
  } catch {
    throw new Error("Could not find the MCP allowlist.");
  }
  if (isWithin(project, canonical)) throw new Error(locationError);

  try {
    const file = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) throw new Error("Expected a regular file.");
      const buffer = Buffer.alloc(maxAllowlistBytes + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > maxAllowlistBytes) throw new Error("Allowlist too large.");
      const contents = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
      return allowlistSchema.parse(JSON.parse(contents));
    } finally {
      await file.close();
    }
  } catch {
    throw new Error("The MCP allowlist must be a regular UTF-8 JSON file with an array of command names.");
  }
}
