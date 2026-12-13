import { mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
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
  it.each(examples)("guards %s for %s", async (name, path, selector) => {
    const target = join(project, path);
    const original = await readFile(target, "utf8");
    const data = JSON.parse(original);
    const invoke = (input: unknown) =>
      runCli([name, "--input-json", JSON.stringify(input), "--json"], output, project);

    expect(await invoke({ ...selector, data: {} })).toBe(2);
    expect(failure()).toMatchObject({ code: "invalid-input" });
    expect(await invoke({ ...selector, data })).toBe(1);
    expect(failure()).toMatchObject({
      code: "confirmation-required",
      details: { currentRevision: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
    const expectedRevision = failure().details.currentRevision;
    expect(await readFile(target, "utf8")).toBe(original);

    await writeFile(target, `${original}\n`);
    expect(await invoke({ ...selector, data, expectedRevision })).toBe(1);
    expect(failure().code).toBe("conflict");
    const { currentRevision } = failure().details;
    expect(currentRevision).not.toBe(expectedRevision);
    expect(await readFile(target, "utf8")).toBe(`${original}\n`);

    expect(await invoke({ ...selector, data, expectedRevision: currentRevision })).toBe(0);
    expect(written()).toEqual({ path, revision: expectedRevision });
    expect(await readFile(target, "utf8")).toBe(original);
    expect(await readdir(join(target, ".."))).not.toContain(`.mds-${path.split("/").at(-1)}.lock`);
  });

  it("creates a missing script and refuses a supplied revision for a missing file", async () => {
    const path = "videos/example/script.json";
    const target = join(project, path);
    const data = JSON.parse(await readFile(target, "utf8"));
    await rm(target);
    const scope = { projectRoot: project };
    const input = { videoSlug: "example", data };
    await expect(
      commands["script-write"].run({ ...input, expectedRevision: "0".repeat(64) }, scope),
    ).rejects.toMatchObject({ code: "conflict", details: { currentRevision: null } });
    expect(await commands["script-write"].run(input, scope)).toMatchObject({ path });
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual(data);
  });

  it("reads a redirected JSON request used by the skills", async () => {
    const target = join(project, "theme/sounds.json");
    await rm(target);
    const input = JSON.stringify({ document: "sounds", data: { sounds: { pop: { prompt: "Pop" } } } });
    const chunks = [Buffer.from(input.slice(0, 12)), Buffer.from(input.slice(12))];
    const args = ["theme-write", "--input-json", "-", "--json"];
    expect(await runCli(args, output, { project, stdin: Readable.from(chunks) })).toBe(0);
    expect(written()).toMatchObject({ path: "theme/sounds.json" });
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual(JSON.parse(input).data);
  });

  it("binds interactive confirmation to the observed revision", async () => {
    const path = "theme/sounds.json";
    const target = join(project, path);
    const data = JSON.parse(await readFile(target, "utf8"));
    const args = ["theme-write", "--input-json", JSON.stringify({ document: "sounds", data }), "--json"];
    const confirm = vi.fn(async () => false);
    const scope = { project, terminal: { stdinIsTTY: true, stdoutIsTTY: true, confirm } };
    expect(await runCli(args, output, scope)).toBe(1);
    expect(failure().code).toBe("confirmation-required");
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining(path));

    confirm.mockImplementationOnce(async () => {
      await writeFile(target, "external edit");
      return true;
    });
    expect(await runCli(args, output, scope)).toBe(1);
    expect(failure().code).toBe("conflict");
    expect(await readFile(target, "utf8")).toBe("external edit");

    confirm.mockResolvedValueOnce(true);
    expect(await runCli(args, output, scope)).toBe(0);
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual(data);
  });

  it("preserves the script when scene IDs are duplicated", async () => {
    const target = join(project, "videos/example/script.json");
    const before = await readFile(target, "utf8");
    const data = JSON.parse(before);
    data.scenes.push(data.scenes[0]);
    await expect(
      commands["script-write"].run({ videoSlug: "example", data }, { projectRoot: project }),
    ).rejects.toMatchObject({ code: "invalid-input", message: expect.stringContaining("Scene 2") });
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
      command.run({
        document: "sounds",
        data: { sounds: { pop: { prompt } } },
        expectedRevision: currentRevision,
      }, scope),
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
