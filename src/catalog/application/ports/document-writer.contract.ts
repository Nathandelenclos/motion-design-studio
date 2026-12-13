import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DocumentWriter } from "./document-writer.js";

export function documentWriterContract(writer: DocumentWriter) {
  const target = { path: "videos/intro/script.json", createParent: true };
  const contents = '{"scenes":[]}\n';
  const revision = createHash("sha256").update(contents).digest("hex");
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "mds-document-contract-"));
    await mkdir(join(root, "videos"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  describe("the project document writer", () => {
    it("reads a snapshot without creating the missing video directory", async () => {
      expect(await writer.read(root, target.path)).toBeNull();
      await expect(stat(join(root, "videos/intro"))).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("publishes the whole document for a new video using the default mode", async () => {
      expect(await writer.replace(root, target, null, contents)).toBe(revision);
      expect(await writer.read(root, target.path)).toEqual({ contents, revision });
      expect((await stat(join(root, target.path))).mode & 0o777).toBe(0o666 & ~process.umask());
    });

    it("refuses a second creation at the same path", async () => {
      const first = await writer.replace(root, target, null, contents);
      await expect(writer.replace(root, target, null, "other contents")).rejects.toMatchObject({
        code: "conflict",
        details: { currentRevision: first },
      });
      expect(await readFile(join(root, target.path), "utf8")).toBe(contents);
    });

    it("publishes only one document when two callers create the same video", async () => {
      const candidates = [contents, '{"scenes":[1]}\n'];
      const results = await Promise.allSettled(
        candidates.map((candidate) => writer.replace(root, target, null, candidate)),
      );
      const winner = results.findIndex((result) => result.status === "fulfilled");
      expect(winner).toBeGreaterThanOrEqual(0);
      expect(results[1 - winner]).toMatchObject({
        status: "rejected",
        reason: { code: "conflict" },
      });
      expect(await readFile(join(root, target.path), "utf8")).toBe(candidates[winner]);
    });

    it("returns the newer revision when a file changes after reading", async () => {
      await writer.replace(root, target, null, contents);
      const edited = `${contents}\n`;
      await writeFile(join(root, target.path), edited);
      await expect(writer.replace(root, target, revision, "older edit")).rejects.toMatchObject({
        code: "conflict",
        details: { currentRevision: createHash("sha256").update(edited).digest("hex") },
      });
      expect(await readFile(join(root, target.path), "utf8")).toBe(edited);
    });
  });
}
