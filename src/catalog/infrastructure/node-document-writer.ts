import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import {
  type DocumentTarget,
  type DocumentWriter,
  maxDocumentBytes,
} from "../application/ports/document-writer.js";
import { revisionConflict } from "../application/use-cases/write-project-document.js";
import { CommandError } from "../command.js";

function code(error: unknown) {
  return (error as NodeJS.ErrnoException).code;
}

function revision(contents: string | Buffer) {
  return createHash("sha256").update(contents).digest("hex");
}

async function entryAt(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (code(error) === "ENOENT") return null;
    throw error;
  }
}

async function documentPath(projectRoot: string, path: string, createParent = false) {
  const root = await realpath(projectRoot);
  const target = join(root, path);
  const parentPath = dirname(target);
  const segments = relative(root, parentPath).split(sep);
  if (segments.some((segment) => segment === "..")) {
    throw new CommandError("forbidden", "The document is outside the project.");
  }
  let parent = root;
  for (const segment of segments) {
    parent = join(parent, segment);
    let entry = await entryAt(parent);
    if (!entry && createParent && parent === parentPath) {
      try {
        await mkdir(parent);
      } catch (error) {
        if (code(error) !== "EEXIST") throw error;
      }
      entry = await entryAt(parent);
    }
    if (!entry) return null;
    if (!entry.isDirectory()) {
      throw new CommandError("forbidden", "Document directories must not be symbolic links.");
    }
  }
  return target;
}

async function readFileSnapshot(target: string | null) {
  if (target === null) return null;
  try {
    const file = await open(
      target,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > maxDocumentBytes) {
        throw new CommandError(
          "check-failed",
          "The document must be a regular file of at most 1 MiB.",
        );
      }
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        length += chunk.length;
        if (length > maxDocumentBytes) {
          throw new CommandError("check-failed", "The document must be at most 1 MiB.");
        }
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks, length);
      return { bytes, revision: revision(bytes), mode: info.mode & 0o777 };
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
  async read(projectRoot: string, path: string, preserveBom = false) {
    try {
      const snapshot = await readFileSnapshot(await documentPath(projectRoot, path));
      if (!snapshot) return null;
      try {
        const contents = new TextDecoder("utf-8", { fatal: true, ignoreBOM: preserveBom }).decode(snapshot.bytes);
        return { contents, revision: snapshot.revision };
      } catch {
        throw new CommandError("check-failed", "The document must use UTF-8.");
      }
    } catch (error) {
      throw documentError(error);
    }
  }

  async revision(projectRoot: string, path: string) {
    try {
      const snapshot = await readFileSnapshot(await documentPath(projectRoot, path));
      return snapshot?.revision ?? null;
    } catch (error) {
      throw documentError(error);
    }
  }

  async replace(
    projectRoot: string,
    target: DocumentTarget,
    observedRevision: string | null,
    contents: string,
  ) {
    await this.commit(projectRoot, target, observedRevision, contents);
    return revision(contents);
  }

  async remove(projectRoot: string, target: DocumentTarget, observedRevision: string) {
    await this.commit(projectRoot, target, observedRevision, null);
  }

  private async commit(
    projectRoot: string,
    { path, createParent }: DocumentTarget,
    observedRevision: string | null,
    contents: string | null,
  ) {
    try {
      const target = await documentPath(
        projectRoot,
        path,
        createParent && observedRevision === null,
      );
      if (!target) {
        if (observedRevision !== null) throw revisionConflict(path, null);
        throw new CommandError("not-found", "The document directory does not exist.");
      }
      const parent = dirname(target);
      const lockName = `.mds-${basename(target)}.lock`;
      const lock = join(parent, lockName);
      try {
        await mkdir(lock, { mode: 0o700 });
      } catch (error) {
        if (code(error) !== "EEXIST") throw error;
        const lockPath = `${path.slice(0, path.lastIndexOf("/") + 1)}${lockName}`;
        throw new CommandError(
          "conflict",
          `Write locked by ${lockPath}. If no writer is running, remove ${lockPath} and its contents, then retry.`,
          { currentRevision: await this.revision(projectRoot, path) },
        );
      }

      const pending = join(lock, "pending");
      try {
        if (contents !== null) await writeFile(pending, contents, { flag: "wx" });
        const currentTarget = await documentPath(projectRoot, path);
        if (currentTarget !== target) {
          throw new CommandError("forbidden", "The project location changed during the write.");
        }
        const current = await readFileSnapshot(currentTarget);
        const currentRevision = current?.revision ?? null;
        if (currentRevision !== observedRevision) {
          throw revisionConflict(path, currentRevision);
        }
        if (contents === null) {
          await unlink(target);
        } else if (current) {
          await chmod(pending, current.mode);
          await rename(pending, target);
        } else {
          try {
            await link(pending, target);
          } catch (error) {
            if (code(error) !== "EEXIST") throw error;
            throw revisionConflict(path, await this.revision(projectRoot, path));
          }
        }
      } finally {
        await rm(pending, { force: true });
        await rmdir(lock);
      }
    } catch (error) {
      throw documentError(error);
    }
  }
}
