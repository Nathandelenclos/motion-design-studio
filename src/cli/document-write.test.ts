import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands } from "../catalog/compose.js";
import { runCli } from "./run.js";

const output = { log: vi.fn(), error: vi.fn() };
const written = () => JSON.parse(output.log.mock.lastCall?.[0]);
const failure = () => JSON.parse(output.error.mock.lastCall?.[0]);
let directory: string;
let project: string;

beforeEach(async () => {
  vi.clearAllMocks();
  directory = await mkdtemp(join(tmpdir(), "mds-write-"));
  project = join(directory, "project");
  expect(await runCli(["init", project, "--no-install"], output)).toBe(0);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const examples = [
  ["script-write", "videos/example/script.json", { videoSlug: "example" }],
  ["theme-write", "theme/tokens.json", { document: "tokens" }],
  ["theme-write", "theme/sounds.json", { document: "sounds" }],
] as const;

describe("catalog document writes", () => {
  it("reports the specific invalid field when writing a complete script", async () => {
    const path = join(project, "videos/example/script.json");
    const contents = await readFile(path, "utf8");
    const data = JSON.parse(contents);
    data.scenes[0].narration = 42;
    const input = JSON.stringify({ videoSlug: "example", data });
    expect(await runCli(["script-write", "--input-json", input, "--json"], output, project)).toBe(2);
    expect(failure()).toMatchObject({
      code: "invalid-input",
      message: "Invalid document write input (data.scenes.0.narration).",
    });
    expect(await readFile(path, "utf8")).toBe(contents);
  });

  describe.each(examples)("%s for %s", (name, path, selector) => {
    const invoke = (input: unknown) =>
      runCli([name, "--input-json", JSON.stringify(input), "--json"], output, project);
    const current = async () => {
      const file = join(project, path);
      const contents = await readFile(file, "utf8");
      const data = JSON.parse(contents);
      const revision = createHash("sha256").update(contents).digest("hex");
      return { file, contents, data, revision };
    };

    it("rejects invalid data before considering a write", async () => {
      const { file, contents } = await current();
      expect(await invoke({ ...selector, data: {} })).toBe(2);
      expect(failure()).toMatchObject({ code: "invalid-input" });
      expect(await readFile(file, "utf8")).toBe(contents);
    });

    it("requires a revision for an unattended replacement", async () => {
      const { file, contents, data, revision } = await current();
      expect(await invoke({ ...selector, data })).toBe(1);
      expect(failure()).toMatchObject({
        code: "confirmation-required",
        details: { currentRevision: revision },
      });
      expect(await readFile(file, "utf8")).toBe(contents);
    });

    it("preserves bytes written after the caller read the document", async () => {
      const { file, contents, data, revision: expectedRevision } = await current();
      const edited = `${contents}
`;
      await writeFile(file, edited);
      expect(await invoke({ ...selector, data, expectedRevision })).toBe(1);
      expect(failure()).toMatchObject({
        code: "conflict",
        details: { currentRevision: createHash("sha256").update(edited).digest("hex") },
      });
      expect(await readFile(file, "utf8")).toBe(edited);
    });

    it("publishes a document at the matching revision and removes the lock", async () => {
      const { file, data, contents } = await current();
      const edited = `${contents}
`;
      await writeFile(file, edited);
      const expectedRevision = createHash("sha256").update(edited).digest("hex");
      expect(await invoke({ ...selector, data, expectedRevision })).toBe(0);
      expect(written()).toEqual({
        path,
        revision: createHash("sha256").update(contents).digest("hex"),
      });
      expect(await readFile(file, "utf8")).toBe(contents);
      expect(await readdir(join(file, ".."))).not.toContain(`.mds-${path.split("/").at(-1)}.lock`);
    });
  });

  it("refuses a supplied revision for a missing script without creating a file", async () => {
    const target = join(project, "videos/example/script.json");
    const data = JSON.parse(await readFile(target, "utf8"));
    await rm(target);
    const input = { videoSlug: "example", data, expectedRevision: "0".repeat(64) };
    await expect(
      commands["script-write"].run(input, { projectRoot: project }),
    ).rejects.toMatchObject({
      code: "conflict",
      details: { currentRevision: null },
    });
    await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reads a redirected JSON request used by the skills", async () => {
    const target = join(project, "theme/sounds.json");
    await rm(target);
    const input = JSON.stringify({
      document: "sounds",
      data: { sounds: { pop: { prompt: "Pop" } } },
    });
    const chunks = [Buffer.from(input.slice(0, 12)), Buffer.from(input.slice(12))];
    const args = ["theme-write", "--input-json", "-", "--json"];
    expect(await runCli(args, output, { project, stdin: Readable.from(chunks) })).toBe(0);
    expect(written()).toMatchObject({ path: "theme/sounds.json" });
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual(JSON.parse(input).data);
  });

  it.each([
    ["theme/tokens.json", ["theme", "tokens"]],
    ["theme/sounds.json", ["theme", "sounds"]],
    ["videos/example/script.json", ["script", "example", "--with-revision"]],
  ])("returns the revision of the same bytes read from %s", async (path, args) => {
    const target = join(project, path);
    const contents = `\uFEFF${await readFile(target, "utf8")}
`;
    await writeFile(target, contents);
    expect(await runCli([...args, "--json"], output, project)).toBe(0);
    expect(written()).toEqual({
      path,
      contents: contents.slice(1),
      revision: createHash("sha256").update(contents).digest("hex"),
    });
  });

  it("creates a script directory for a new video without changing an existing script", async () => {
    const original = join(project, "videos/example/script.json");
    const contents = await readFile(original, "utf8");
    const path = "videos/new-film/script.json";
    expect(await runCli(["script", "new-film", "--with-revision", "--json"], output, project)).toBe(
      1,
    );
    expect(failure().code).toBe("not-found");
    const input = JSON.stringify({ videoSlug: "new-film", data: JSON.parse(contents) });
    expect(await runCli(["script-write", "--input-json", input, "--json"], output, project)).toBe(
      0,
    );
    expect(written()).toMatchObject({ path });
    expect(await readFile(join(project, path), "utf8")).toBe(contents);
    expect(await readFile(original, "utf8")).toBe(contents);
  });

  it.each(["../example", "a/b", "..", "a\\b"])("rejects traversal slug %s", async (videoSlug) => {
    const original = await readFile(join(project, "videos/example/script.json"), "utf8");
    const input = JSON.stringify({ videoSlug, data: JSON.parse(original) });
    expect(await runCli(["script-write", "--input-json", input, "--json"], output, project)).toBe(
      2,
    );
    expect(failure().code).toBe("invalid-input");
    expect(await readdir(join(project, "videos"))).toEqual(["example"]);
  });

  it.each([
    ["invalid UTF-8", Buffer.from([0xc3, 0x28])],
    ["an oversized stream", Buffer.alloc(1024 * 1024 + 1025)],
  ])("rejects %s on stdin without writing", async (_name, input) => {
    const args = ["theme-write", "--input-json", "-", "--json"];
    const target = join(project, "theme/sounds.json");
    const contents = await readFile(target, "utf8");
    expect(await runCli(args, output, { project, stdin: Readable.from([input]) })).toBe(2);
    expect(failure().code).toBe("invalid-input");
    expect(await readFile(target, "utf8")).toBe(contents);
  });

  it("preserves existing permissions when replacing a file", async () => {
    const target = join(project, "theme/sounds.json");
    await chmod(target, 0o664);
    const before = await readFile(target);
    const expectedRevision = createHash("sha256").update(before).digest("hex");
    const input = {
      document: "sounds",
      data: { sounds: { pop: { prompt: "Pop" } } },
      expectedRevision,
    };
    await commands["theme-write"].run(input, { projectRoot: project });
    expect((await stat(target)).mode & 0o777).toBe(0o664);
  });

  it("reports the exact orphan lock and leaves it for manual cleanup", async () => {
    const lockPath = "theme/.mds-sounds.json.lock";
    const lock = join(project, lockPath);
    await mkdir(lock);
    await writeFile(join(lock, "pending"), "interrupted write");
    const command = commands["theme-write"];
    const input = { document: "sounds", data: { sounds: {} } };
    const scope = { projectRoot: project };
    const { currentRevision } = await command.prepare(input, scope);
    await expect(
      command.run({ ...input, expectedRevision: currentRevision }, scope),
    ).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringContaining(`remove ${lockPath}`),
      details: { currentRevision },
    });
    expect(await readFile(join(lock, "pending"), "utf8")).toBe("interrupted write");
  });

  describe("interactive replacement", () => {
    const path = "theme/sounds.json";
    const data = { sounds: { pop: { prompt: "Pop" } } };
    const args = [
      "theme-write",
      "--input-json",
      JSON.stringify({ document: "sounds", data }),
      "--json",
    ];
    const scope = (confirm: (message: string) => Promise<boolean>) => ({
      project,
      terminal: { stdinIsTTY: true, stdoutIsTTY: true, confirm },
    });

    it("preserves the document when the user declines", async () => {
      const target = join(project, path);
      const before = await readFile(target, "utf8");
      const confirm = vi.fn(async () => false);
      expect(await runCli(args, output, scope(confirm))).toBe(1);
      expect(failure().code).toBe("confirmation-required");
      expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining(path));
      expect(await readFile(target, "utf8")).toBe(before);
    });

    it("refuses confirmation when the file changed during the prompt", async () => {
      const target = join(project, path);
      const confirm = async () => {
        await writeFile(target, "external edit");
        return true;
      };
      expect(await runCli(args, output, scope(confirm))).toBe(1);
      expect(failure().code).toBe("conflict");
      expect(await readFile(target, "utf8")).toBe("external edit");
    });

    it("publishes the replacement after approval of the observed revision", async () => {
      expect(
        await runCli(
          args,
          output,
          scope(async () => true),
        ),
      ).toBe(0);
      expect(JSON.parse(await readFile(join(project, path), "utf8"))).toEqual(data);
    });
  });

  it("preserves the script when scene IDs are duplicated", async () => {
    const target = join(project, "videos/example/script.json");
    const before = await readFile(target, "utf8");
    const data = JSON.parse(before);
    data.scenes.push(data.scenes[0]);
    await expect(
      commands["script-write"].run({ videoSlug: "example", data }, { projectRoot: project }),
    ).rejects.toMatchObject({
      code: "invalid-input",
      message: `Scene ${data.scenes.length}: id is duplicated.`,
    });
    expect(await readFile(target, "utf8")).toBe(before);
  });

  it("rejects file and directory symlinks", async () => {
    const themeDirectory = join(project, "theme");
    const soundsPath = join(themeDirectory, "sounds.json");
    const original = await readFile(soundsPath, "utf8");
    const input = { document: "sounds", data: JSON.parse(original) };
    const scope = { projectRoot: project };
    const outsideFile = join(directory, "outside.json");
    await rename(soundsPath, outsideFile);
    await symlink(outsideFile, soundsPath);
    await expect(commands["theme-write"].run(input, scope)).rejects.toMatchObject({
      code: "forbidden",
    });

    const moved = join(directory, "theme");
    await rename(themeDirectory, moved);
    await symlink(moved, themeDirectory, "dir");
    await expect(commands["theme-write"].run(input, scope)).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(await readFile(outsideFile, "utf8")).toBe(original);
  });

  it("allows only one write from the same expected revision", async () => {
    const scope = { projectRoot: project };
    const command = commands["theme-write"];
    const preset = { document: "sounds", data: { sounds: {} } };
    const { currentRevision } = await command.prepare(preset, scope);
    const requests = ["click", "chime"].map((prompt) =>
      command.run(
        {
          document: "sounds",
          data: { sounds: { pop: { prompt } } },
          expectedRevision: currentRevision,
        },
        scope,
      ),
    );
    const settled = await Promise.allSettled(requests);
    const successful = settled.filter((result) => result.status === "fulfilled");
    expect(successful).toHaveLength(1);
    expect(settled).toContainEqual({
      status: "rejected",
      reason: expect.objectContaining({ code: "conflict" }),
    });
  });
});
