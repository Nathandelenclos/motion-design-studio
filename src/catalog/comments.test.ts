import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../cli/run.js";
import { maxDocumentBytes } from "./application/ports/document-writer.js";
import { commands } from "./compose.js";

let projectRoot: string;
const videoSlug = "example";
const input = { videoSlug, startFrame: 3, endFrame: 8, text: "Hold the title" };
const note = "Extended the title scene by five frames.";

beforeEach(async () => {
  projectRoot = await mkdtemp(join(tmpdir(), "mds-comments-"));
  await mkdir(join(projectRoot, "videos", videoSlug), { recursive: true });
  await writeFile(join(projectRoot, "videos", videoSlug, "video.json"), "{}");
});

afterEach(async () => rm(projectRoot, { recursive: true, force: true }));

describe("Frame comments", () => {
  it("pins a range and keeps its resolution note in history", async () => {
    const scope = { projectRoot };
    await expect(
      commands.comments.run({ videoSlug }, scope),
    ).resolves.toMatchObject({
      comments: [],
      revision: null,
    });
    const first = await commands["comments-add"].run(input, scope);
    const open = await commands.comments.run(
      { videoSlug, status: "open" },
      scope,
    );
    expect(open).toMatchObject({
      revision: first.revision,
      comments: [
        { startFrame: 3, endFrame: 8, text: input.text, status: "open" },
      ],
    });
    const id = open.comments[0].id;
    const resolution = { videoSlug, id, note };
    await expect(
      commands["comments-resolve"].run(resolution, scope),
    ).rejects.toMatchObject({
      code: "confirmation-required",
    });
    const second = await commands["comments-resolve"].run(
      {
        ...resolution,
        expectedRevision: open.revision,
      },
      scope,
    );
    expect(second.revision).not.toBe(open.revision);
    await expect(
      commands.comments.run({ videoSlug, status: "open" }, scope),
    ).resolves.toMatchObject({
      comments: [],
    });
    expect(
      JSON.parse(await readFile(join(projectRoot, second.path), "utf8")),
    ).toEqual({
      $schema: "../../.schemas/comments.json",
      videoSlug,
      comments: [
        {
          id,
          status: "resolved",
          startFrame: 3,
          endFrame: 8,
          text: input.text,
          note,
        },
      ],
    });
  });

  it("prepares an addition without creating a file and rejects stale revisions", async () => {
    const scope = { projectRoot };
    const path = `videos/${videoSlug}/comments.json`;
    const add = commands["comments-add"];

    await expect(add.prepare(input, scope)).resolves.toEqual({
      path,
      currentRevision: null,
    });
    await expect(readFile(join(projectRoot, path))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      add.prepare({ ...input, endFrame: 1 }, scope),
    ).rejects.toMatchObject({
      code: "invalid-input",
    });

    const { revision } = await add.run(input, scope);
    await expect(
      add.prepare({ ...input, expectedRevision: revision }, scope),
    ).resolves.toEqual({
      path,
      currentRevision: revision,
    });
    await expect(
      add.prepare({ ...input, expectedRevision: null }, scope),
    ).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(
      commands.comments.run({ videoSlug }, scope),
    ).resolves.toMatchObject({
      revision,
      comments: [expect.objectContaining({ text: input.text })],
    });
  });

  it("prepares resolution of an open comment without changing its history", async () => {
    const scope = { projectRoot };
    const { path, revision } = await commands["comments-add"].run(input, scope);
    const {
      comments: [comment],
    } = await commands.comments.run({ videoSlug }, scope);
    const resolve = commands["comments-resolve"];
    const request = {
      videoSlug,
      id: comment.id,
      note,
      expectedRevision: revision,
    };

    await expect(resolve.prepare(request, scope)).resolves.toEqual({
      path,
      currentRevision: revision,
    });
    await expect(
      resolve.prepare(
        { ...request, id: "00000000-0000-4000-8000-000000000000" },
        scope,
      ),
    ).rejects.toMatchObject({ code: "not-found" });
    await expect(
      commands.comments.run({ videoSlug }, scope),
    ).resolves.toMatchObject({
      revision,
      comments: [comment],
    });

    const resolved = await resolve.run(request, scope);
    await expect(
      resolve.prepare(
        { ...request, expectedRevision: resolved.revision },
        scope,
      ),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("refuses a prepared write that would exceed the history size limit", async () => {
    const scope = { projectRoot };
    const text = "🎞".repeat(300);
    const history = (count: number) =>
      JSON.stringify(
        {
          videoSlug,
          comments: Array.from({ length: count }, (_, index) => ({
            ...input,
            videoSlug: undefined,
            id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
            status: "open",
            text,
          })),
        },
        null,
        2,
      );
    const one = Buffer.byteLength(history(1));
    const perComment = Buffer.byteLength(history(2)) - one;
    const count = 1 + Math.floor((maxDocumentBytes - one) / perComment);
    const file = join(projectRoot, "videos", videoSlug, "comments.json");
    await writeFile(file, history(count));
    const { revision } = await commands.comments.run({ videoSlug }, scope);
    const request = { ...input, text, expectedRevision: revision };

    await expect(
      commands["comments-add"].prepare(request, scope),
    ).rejects.toMatchObject({
      code: "invalid-input",
      message: "The document must be at most 1 MiB.",
    });
    await expect(
      commands["comments-add"].run(request, scope),
    ).rejects.toMatchObject({
      code: "invalid-input",
    });
    await expect(
      commands.comments.run({ videoSlug }, scope),
    ).resolves.toMatchObject({ revision });
  });

  it("rejects a stale or competing write and preserves the successful comment", async () => {
    const scope = { projectRoot };
    const first = await commands["comments-add"].run(input, scope);
    const results = await Promise.allSettled(
      ["Start earlier", "Change the color"].map((text) =>
        commands["comments-add"].run(
          { ...input, text, expectedRevision: first.revision },
          scope,
        ),
      ),
    );
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(
      1,
    );
    expect(
      results.filter(({ status }) => status === "rejected")[0],
    ).toMatchObject({
      reason: { code: "conflict" },
    });
    await expect(
      commands.comments.run({ videoSlug }, scope),
    ).resolves.toMatchObject({
      comments: [
        expect.objectContaining({ text: input.text }),
        expect.anything(),
      ],
    });
  });

  it("refuses traversal, invalid ranges, or corrupt history without a write", async () => {
    const scope = { projectRoot };
    for (const invalid of [
      { videoSlug: "../example" },
      { endFrame: 2 },
      { text: " " },
    ]) {
      await expect(
        commands["comments-add"].run({ ...input, ...invalid }, scope),
      ).rejects.toMatchObject({ code: "invalid-input" });
    }
    const filename = join(projectRoot, "videos", videoSlug, "comments.json");
    await expect(readFile(filename)).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(filename, '{"comments":[{}]}');
    await expect(
      commands["comments-add"].run(input, scope),
    ).rejects.toMatchObject({ code: "check-failed" });
    await expect(readFile(filename, "utf8")).resolves.toBe('{"comments":[{}]}');
  });

  it("serves machine-readable data through the public CLI", async () => {
    const stdout: string[] = [];
    const output = {
      log: (value: string) => stdout.push(value),
      error: (value: string) => stdout.push(value),
    };
    for (const [command, request] of [
      ["comments-add", input],
      ["comments", { videoSlug }],
    ] as const) {
      expect(
        await runCli(
          [command, "--input-json", JSON.stringify(request), "--json"],
          output,
          projectRoot,
        ),
      ).toBe(0);
    }
    expect(JSON.parse(stdout[1])).toMatchObject({
      comments: [{ text: input.text }],
    });
  });
});
