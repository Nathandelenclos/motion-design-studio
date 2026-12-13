import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ScriptError, type ScriptReader } from "../application/ports/script-reader.js";

const maxScriptBytes = 1024 * 1024;

function isWithin(root: string, path: string): boolean {
  const target = relative(root, path);
  return target !== ".." && !target.startsWith(`..${sep}`) && !isAbsolute(target);
}

async function realExistingAncestor(path: string): Promise<string> {
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return realExistingAncestor(dirname(path));
    }
    throw error;
  }
  return realpath(path);
}

export class NodeScriptReader implements ScriptReader {
  async read(projectRoot: string, videoSlug: string): Promise<string> {
    try {
      const root = await realpath(projectRoot);
      const path = await realpath(join(root, "videos", videoSlug, "script.json"));
      if (!isWithin(root, path)) {
        throw new ScriptError("forbidden", "The script is outside the project.");
      }

      const file = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > maxScriptBytes) {
          throw new ScriptError(
            "check-failed",
            "The script must be a regular file of at most 1 MiB.",
          );
        }
        const buffer = Buffer.alloc(maxScriptBytes + 1);
        let length = 0;
        while (length < buffer.length) {
          const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
          if (bytesRead === 0) break;
          length += bytesRead;
        }
        if (length > maxScriptBytes) {
          throw new ScriptError("check-failed", "The script must be at most 1 MiB.");
        }
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
        } catch {
          throw new ScriptError("check-failed", "The script must use UTF-8.");
        }
      } finally {
        await file.close();
      }
    } catch (error) {
      if (error instanceof ScriptError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        throw new ScriptError("not-found", "No script exists for this video.");
      }
      if (code === "EACCES" || code === "EPERM" || code === "ELOOP") {
        throw new ScriptError("forbidden", "The script cannot be accessed.");
      }
      throw new ScriptError("internal", "Could not read the script.");
    }
  }

  async checkProjectSchema(projectRoot: string, videoSlug: string, reference: string): Promise<void> {
    const forbidden = "The script schema must refer to a file inside the project.";
    if (!reference || reference.length > 1024 || /^[\s/\\]|^[a-z][a-z0-9+.-]*:/i.test(reference)) {
      throw new ScriptError("forbidden", forbidden);
    }
    try {
      const root = await realpath(projectRoot);
      const script = pathToFileURL(join(root, "videos", videoSlug, "script.json"));
      const schema = new URL(reference, script);
      const target = fileURLToPath(schema);
      if (isWithin(root, target) && isWithin(root, await realExistingAncestor(target))) return;
    } catch {
      // Do not return path or URL details from filesystem errors.
    }
    throw new ScriptError("forbidden", forbidden);
  }
}
