import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { CommandError } from "./command.js";
import { type DocumentWriter, maxDocumentBytes, revisionConflict } from "./document-write.js";

function code(error: unknown) {
  return (error as NodeJS.ErrnoException).code;
}

function revision(contents: string | Buffer) {
  return createHash("sha256").update(contents).digest("hex");
}

async function documentPath(projectRoot: string, path: string) {
  const root = await realpath(projectRoot);
  const target = join(root, path);
  const segments = relative(root, dirname(target)).split(sep);
  if (segments.some((segment) => segment === "..")) {
    throw new CommandError("forbidden", "The document is outside the project.");
  }
  let parent = root;
  for (const segment of segments) {
    parent = join(parent, segment);
    if (!(await lstat(parent)).isDirectory()) {
      throw new CommandError("forbidden", "Document directories must not be symbolic links.");
    }
  }
  return target;
}

async function readRevision(target: string) {
  try {
    const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > maxDocumentBytes) {
        throw new CommandError("check-failed", "The document must be a regular file of at most 1 MiB.");
      }
      const hash = createHash("sha256");
      let length = 0;
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        length += chunk.length;
        if (length > maxDocumentBytes) {
          throw new CommandError("check-failed", "The document must be at most 1 MiB.");
        }
        hash.update(chunk);
      }
      return hash.digest("hex");
    } finally {
      await file.close();
    }
  } catch (error) {
    if (code(error) === "ENOENT") return null;
    throw error;
  }
}

function documentError(error: unknown): CommandError {
  if (error instanceof CommandError) return error;
  switch (code(error)) {
    case "ENOENT":
    case "ENOTDIR":
      return new CommandError("not-found", "The document directory does not exist.");
    case "EACCES":
    case "EPERM":
    case "ELOOP":
      return new CommandError("forbidden", "The document cannot be accessed.");
    default:
      return new CommandError("internal", "Could not access the project document.");
  }
}

export class NodeDocumentWriter implements DocumentWriter {
  async revision(projectRoot: string, path: string) {
    try {
      return await readRevision(await documentPath(projectRoot, path));
    } catch (error) {
      throw documentError(error);
    }
  }

  async replace(projectRoot: string, path: string, observedRevision: string | null, contents: string) {
    try {
      const target = await documentPath(projectRoot, path);
      const parent = dirname(target);
      const lock = join(parent, `.mds-${basename(target)}.lock`);
      try {
        await mkdir(lock, { mode: 0o700 });
      } catch (error) {
        if (code(error) !== "EEXIST") throw error;
        throw new CommandError("conflict", `Another write to ${path} is in progress.`, {
          currentRevision: await readRevision(target),
        });
      }

      const pending = join(lock, "pending");
      try {
        await writeFile(pending, contents, { flag: "wx", mode: 0o600 });
        const currentTarget = await documentPath(projectRoot, path);
        if (currentTarget !== target) {
          throw new CommandError("forbidden", "The project location changed during the write.");
        }
        const currentRevision = await readRevision(currentTarget);
        if (currentRevision !== observedRevision) {
          throw revisionConflict(path, currentRevision);
        }
        if (currentRevision === null) {
          try {
            await link(pending, target);
          } catch (error) {
            if (code(error) !== "EEXIST") throw error;
            throw revisionConflict(path, await this.revision(projectRoot, path));
          }
        } else {
          await rename(pending, target);
        }
        return revision(contents);
      } finally {
        await rm(pending, { force: true });
        await rmdir(lock);
      }
    } catch (error) {
      throw documentError(error);
    }
  }
}
