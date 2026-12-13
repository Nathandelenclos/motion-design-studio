import { createHash } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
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
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (code(error) === "ENOENT") return null;
    throw error;
  }
}

function directoryIdentity(entry: BigIntStats) {
  return `${entry.dev}:${entry.ino}:${entry.birthtimeNs}`;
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
  const identities = [directoryIdentity(await lstat(root, { bigint: true }))];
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
    identities.push(directoryIdentity(entry));
  }
  return { target, identity: identities.join("/") };
}

function assertIdentity(
  path: string,
  actual: string | undefined,
  expected: string | undefined,
) {
  if (expected !== undefined && actual !== expected) {
    throw new CommandError("conflict", `The project or video directory for ${path} changed. Read it again before writing.`);
  }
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
      const location = await documentPath(projectRoot, path);
      const snapshot = await readFileSnapshot(location?.target ?? null);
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

  async directoryIdentity(projectRoot: string, path: string) {
    try {
      const location = await documentPath(projectRoot, path);
      if (!location) throw new CommandError("not-found", "The document directory does not exist.");
      return location.identity;
    } catch (error) {
      throw documentError(error);
    }
  }

  async revision(projectRoot: string, path: string, expectedIdentity?: string) {
    try {
      const location = await documentPath(projectRoot, path);
      assertIdentity(path, location?.identity, expectedIdentity);
      const snapshot = await readFileSnapshot(location?.target ?? null);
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
    { path, createParent, directoryIdentity: expectedIdentity }: DocumentTarget,
    observedRevision: string | null,
    contents: string | null,
  ) {
    try {
      const location = await documentPath(
        projectRoot,
        path,
        createParent && observedRevision === null,
      );
      assertIdentity(path, location?.identity, expectedIdentity);
      if (!location) {
        if (observedRevision !== null) throw revisionConflict(path, null);
        throw new CommandError("not-found", "The document directory does not exist.");
      }
      const { target } = location;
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
      const lockEntry = await entryAt(lock);
      if (!lockEntry) throw revisionConflict(path, null);
      try {
        if (expectedIdentity) {
          await this.checkTarget(projectRoot, path, target, expectedIdentity);
        }
        if (contents !== null) await writeFile(pending, contents, { flag: "wx" });
        await this.checkTarget(projectRoot, path, target, expectedIdentity);
        const current = await readFileSnapshot(target);
        const currentRevision = current?.revision ?? null;
        if (currentRevision !== observedRevision) {
          throw revisionConflict(path, currentRevision);
        }
        if (current && contents !== null) await chmod(pending, current.mode);
        if (expectedIdentity) {
          await this.checkTarget(projectRoot, path, target, expectedIdentity);
        }
        if (contents === null) {
          await unlink(target);
        } else if (current) {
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
        const remaining = await entryAt(lock);
        if (remaining && directoryIdentity(remaining) === directoryIdentity(lockEntry)) {
          await rm(pending, { force: true });
          await rmdir(lock);
        }
      }
    } catch (error) {
      throw documentError(error);
    }
  }

  private async checkTarget(projectRoot: string, path: string, target: string, expectedIdentity?: string) {
    const current = await documentPath(projectRoot, path);
    assertIdentity(path, current?.identity, expectedIdentity);
    if (current?.target !== target) {
      throw new CommandError("forbidden", "The project location changed during the write.");
    }
  }
}
