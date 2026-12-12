import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { build } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "./run.js";

const output = { log: vi.fn(), error: vi.fn() };
let temporary: string;
let project: string;

beforeEach(async () => {
  vi.clearAllMocks();
  temporary = await mkdtemp(join(tmpdir(), "mds-init-"));
  project = join(temporary, "My Project");
});

afterEach(async () => {
  await rm(temporary, { recursive: true, force: true });
});

const read = (file: string) => readFile(join(project, file), "utf8");

describe("init command", () => {
  it("creates an example project with local schemas and agent instructions offline", async () => {
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);
    expect(output.error).not.toHaveBeenCalled();

    expect(JSON.parse(await read("motion.json"))).toMatchObject({
      name: "My Project",
      formatVersion: 1,
    });
    for (const file of [
      "motion.json",
      "theme/tokens.json",
      "videos/example/video.json",
      "videos/example/script.json",
    ]) {
      const data = JSON.parse(await read(file));
      const schema = await readFile(resolve(project, dirname(file), data.$schema), "utf8");
      expect(JSON.parse(schema)).toMatchObject({ type: "object" });
    }
    expect(await read("AGENTS.md")).toContain(".agents/skills/");
    expect(await read("CLAUDE.md")).toContain(".claude/skills/");
    expect(await readdir(join(project, "library", "music"))).toEqual([]);

    const bundle = await build({
      root: project,
      configFile: false,
      logLevel: "silent",
      oxc: { jsx: { runtime: "automatic" } },
      build: {
        write: false,
        lib: {
          entry: join(project, "videos/example/scenes/intro.tsx"),
          formats: ["es"],
        },
        rolldownOptions: {
          external: ["remotion", "react/jsx-runtime", "react/jsx-dev-runtime"],
        },
      },
    });
    expect(bundle).toBeDefined();
  });

  it("accepts an existing empty directory", async () => {
    await mkdir(project);
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);
  });

  it("resolves a relative project path from the invoking directory", async () => {
    expect(await runCli(["init", relative(process.cwd(), project), "--no-install"], output)).toBe(
      0,
    );
    expect(JSON.parse(await read("motion.json")).name).toBe("My Project");
  });

  it("refuses a non-empty directory and leaves its files intact", async () => {
    await mkdir(project);
    await writeFile(join(project, "motion.json"), "old manifest");

    expect(await runCli(["init", project, "--no-install"], output)).toBe(1);
    expect(output.error).toHaveBeenCalledWith(expect.stringContaining("--force"));
    expect(await readdir(project)).toEqual(["motion.json"]);
    expect(await read("motion.json")).toBe("old manifest");
  });

  it("replaces generated files and preserves unrelated files when forced", async () => {
    await mkdir(project);
    await writeFile(join(project, "motion.json"), "old manifest");
    await writeFile(join(project, "notes.txt"), "keep me");

    expect(await runCli(["init", project, "--force", "--no-install"], output)).toBe(0);
    expect(JSON.parse(await read("motion.json")).formatVersion).toBe(1);
    expect(await read("notes.txt")).toBe("keep me");
  });

  it("refuses a generated directory symlink before changing an existing manifest", async () => {
    await mkdir(project);
    await writeFile(join(project, "motion.json"), "keep me");
    await symlink(temporary, join(project, "theme"), "junction");

    expect(await runCli(["init", project, "--force", "--no-install"], output)).toBe(1);
    expect(await read("motion.json")).toBe("keep me");
    expect(await readdir(temporary)).toEqual(["My Project"]);
  });

  it.each(
    [[], ["--unknown"], ["a", "b"], [" "], ["bad\u0000path"]].map((args) => ({
      args,
    })),
  )("rejects invalid init arguments %j before writing", async ({ args }) => {
    expect(await runCli(["init", ...args], output)).toBe(1);
    expect(await readdir(temporary)).toEqual([]);
  });

  it("prints command help without writing", async () => {
    expect(await runCli(["init", "--help"], output)).toBe(0);
    expect(output.log).toHaveBeenCalledWith(expect.stringContaining("--no-install"));
    expect(await readdir(temporary)).toEqual([]);
  });
});
