import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { ScriptError, type ScriptReader } from "../application/ports/script-reader.js";

const maxScriptBytes = 1024 * 1024;

export class NodeScriptReader implements ScriptReader {
  async read(projectRoot: string, videoSlug: string): Promise<string> {
    try {
      const root = await realpath(projectRoot);
      const path = await realpath(join(root, "videos", videoSlug, "script.json"));
      const target = relative(root, path);
      if (target === ".." || target.startsWith(`..${sep}`) || isAbsolute(target)) {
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
}
