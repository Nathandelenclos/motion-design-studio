import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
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
  it("creates an example project manifest offline", async () => {
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);
    expect(output.error).not.toHaveBeenCalled();

    expect(JSON.parse(await read("motion.json"))).toMatchObject({
      name: "My Project",
      formatVersion: 1,
    });
  });

  it("references local schemas for the generated JSON files", async () => {
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);

    for (const file of [
      "motion.json",
      "theme/tokens.json",
      "theme/sounds.json",
      "videos/example/video.json",
      "videos/example/script.json",
    ]) {
      const data = JSON.parse(await read(file));
      const schema = await readFile(resolve(project, dirname(file), data.$schema), "utf8");
      expect(JSON.parse(schema)).toMatchObject({ type: "object" });
    }
  });

  it("leaves instructions for using the same skills in both agents", async () => {
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);

    expect(await read("AGENTS.md")).toContain(".agents/skills/");
    expect(await read("CLAUDE.md")).toContain(".claude/skills/");
    expect(await read("CLAUDE.md")).toContain(".agents/skills/");
  });

  it("links Claude Code skills to the shared skills directory", async () => {
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);

    const skills = join(project, ".claude", "skills");
    if (process.platform !== "win32") {
      expect(await readlink(skills)).toBe("../.agents/skills");
    }
    expect(await realpath(skills)).toBe(await realpath(join(project, ".agents", "skills")));
  });

  it("preserves the shared skills link when reinitializing with force", async () => {
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);
    const skills = join(project, ".claude", "skills");
    const target = await readlink(skills);

    expect(await runCli(["init", project, "--force", "--no-install"], output)).toBe(0);
    expect(await readlink(skills)).toBe(target);
  });

  it("keeps an existing Claude Code skills directory when forced", async () => {
    const skills = join(project, ".claude", "skills");
    await mkdir(skills, { recursive: true });
    await writeFile(join(skills, "custom.md"), "keep me");

    expect(await runCli(["init", project, "--force", "--no-install"], output)).toBe(0);
    expect(await read(".claude/skills/custom.md")).toBe("keep me");
  });

  it("creates an empty music library", async () => {
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);

    expect(await readdir(join(project, "library", "music"))).toEqual(["library.json"]);
    expect(JSON.parse(await read("library/music/library.json"))).toEqual({
      $schema: "../../.schemas/music-library.json",
      tracks: {},
    });
  });

  it("bundles both example scenes offline", async () => {
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);
    await symlink(
      fileURLToPath(new URL("../../node_modules", import.meta.url)),
      join(project, "node_modules"),
      "junction",
    );

    const bundle = await build({
      root: project,
      configFile: false,
      logLevel: "silent",
      resolve: {
        alias: {
          "motion-design-studio/runtime": fileURLToPath(
            new URL("../runtime/index.ts", import.meta.url),
          ),
        },
      },
      oxc: { jsx: { runtime: "automatic" } },
      build: {
        write: false,
        lib: {
          entry: [
            join(project, "videos/example/scenes/intro.tsx"),
            join(project, "videos/example/scenes/product-shot.tsx"),
          ],
          formats: ["es"],
        },
        rolldownOptions: {
          external: ["remotion", "react", "react/jsx-runtime", "react/jsx-dev-runtime"],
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

  it.each([{ flags: [] }, { flags: ["--force"] }])(
    "names the staging folder after an interrupted init ($flags)",
    async ({ flags }) => {
      const staging = join(project, ".mds-init");
      await mkdir(staging, { recursive: true });
      await writeFile(join(project, "motion.json"), "keep me");

      expect(await runCli(["init", project, "--no-install", ...flags], output)).toBe(1);
      expect(output.error).toHaveBeenCalledWith(expect.stringContaining(staging));
      expect(await read("motion.json")).toBe("keep me");
    },
  );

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
