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
import { commands, composeInit } from "../catalog/compose.js";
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
  vi.restoreAllMocks();
  await rm(temporary, { recursive: true, force: true });
});

const read = (file: string) => readFile(join(project, file), "utf8");

describe("init command", () => {
  it("warns when the official skills cannot be fetched offline", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));

    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);
    expect(fetch).toHaveBeenCalledOnce();
    expect(output.log).toHaveBeenCalledWith(
      expect.stringContaining("Warning: Could not install the official Remotion skills."),
    );
    expect(output.log).toHaveBeenCalledWith(
      expect.stringContaining("https://www.remotion.dev/docs/terms-4-0"),
    );
    expect(await read(".agents/skills/storyboard/SKILL.md")).toContain("Storyboard");
  });

  it.each([
    { skillsAvailable: false, installerSucceeds: true },
    { skillsAvailable: false, installerSucceeds: false },
    { skillsAvailable: true, installerSucceeds: true },
    { skillsAvailable: true, installerSucceeds: false },
  ])("reports skill availability ($skillsAvailable) when npm succeeds ($installerSucceeds)", async ({
    skillsAvailable,
    installerSucceeds,
  }) => {
    const install = vi.fn(async () => {
      if (!installerSucceeds) throw new Error("npm install failed");
    });
    const skills = [{ name: "remotion-markup", files: new Map([["SKILL.md", Buffer.from("markup")]]) }];
    vi.spyOn(commands.init, "run").mockImplementation(
      composeInit({ load: async () => (skillsAvailable ? skills : undefined) }, { install }).run,
    );

    expect(await runCli(["init", project], output)).toBe(installerSucceeds ? 0 : 1);
    expect(install).toHaveBeenCalledWith(project);
    expect(await read("motion.json")).toContain("My Project");
    const warning = expect.stringContaining("https://www.remotion.dev/docs/terms-4-0");
    if (skillsAvailable) {
      expect(await read(".agents/skills/remotion-markup/SKILL.md")).toBe("markup");
      expect(output.log).not.toHaveBeenCalledWith(warning);
    } else {
      expect(output.log).toHaveBeenCalledWith(warning);
    }
    if (!installerSucceeds) {
      expect(output.error).toHaveBeenCalledWith(expect.stringContaining("npm install failed"));
    }
  });

  it("installs the official skills and their references alongside bundled skills", async () => {
    vi.spyOn(commands.init, "run").mockImplementation(
      composeInit({
        load: async () => [
          {
            name: "remotion-markup",
            files: new Map([
              ["SKILL.md", Buffer.from("Remotion markup")],
              ["references/animation.md", Buffer.from("Animation guidance")],
            ]),
          },
        ],
      }).run,
    );

    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);
    expect(await read(".agents/skills/storyboard/SKILL.md")).toContain("remotion-markup");
    expect(await read(".agents/skills/remotion-markup/SKILL.md")).toBe("Remotion markup");
    expect(await read(".claude/skills/remotion-markup/references/animation.md")).toBe(
      "Animation guidance",
    );
    expect(await read(".gitignore")).toContain("/.agents/skills/remotion-*/");
    expect(await read(".gitignore")).toContain("/.claude/skills/remotion-*/");
  });

  it("keeps a colliding skill directory intact when forced", async () => {
    vi.spyOn(commands.init, "run").mockImplementation(
      composeInit({
        load: async () => [
          { name: "storyboard", files: new Map([["SKILL.md", Buffer.from("upstream collision")]]) },
          {
            name: "remotion-markup",
            files: new Map([
              ["SKILL.md", Buffer.from("upstream replacement")],
              ["references/animation.md", Buffer.from("upstream addition")],
            ]),
          },
        ],
      }).run,
    );
    const root = ".agents/skills/remotion-markup";
    await mkdir(join(project, root), { recursive: true });
    await writeFile(join(project, root, "SKILL.md"), "custom markup");

    expect(await runCli(["init", project, "--force", "--no-install"], output)).toBe(0);
    expect(await read(`${root}/SKILL.md`)).toBe("custom markup");
    expect(await readdir(join(project, root))).toEqual(["SKILL.md"]);
    expect(await read(".agents/skills/storyboard/SKILL.md")).toContain("Storyboard");
    expect(output.log).toHaveBeenCalledWith(expect.stringContaining(`Kept ${root}.`));
  });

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

  it("installs the bundled skills at the discovery paths for both agents", async () => {
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);

    const source = new URL("../../skills/", import.meta.url);
    const names = (await readdir(source, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(names).toContain("create-theme");
    for (const root of [".agents/skills", ".claude/skills"]) {
      expect((await readdir(join(project, root))).sort()).toEqual(names);
      for (const name of names) {
        expect(await read(`${root}/${name}/SKILL.md`)).toBe(
          await readFile(new URL(`${name}/SKILL.md`, source), "utf8"),
        );
      }
    }
  });

  it("refuses a bundled skill directory symlink before changing the project", async () => {
    const skills = join(project, ".agents", "skills");
    await mkdir(skills, { recursive: true });
    await writeFile(join(project, "motion.json"), "keep the manifest");
    const outsideSkill = join(temporary, "outside-skill");
    await mkdir(outsideSkill);
    await symlink(outsideSkill, join(skills, "create-theme"), "junction");

    expect(await runCli(["init", project, "--force", "--no-install"], output)).toBe(1);
    expect(await read("motion.json")).toBe("keep the manifest");
    expect(await readdir(outsideSkill)).toEqual([]);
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

  it("adds a missing bundled skill to an existing Claude Code skills directory", async () => {
    await mkdir(join(project, ".claude", "skills", "create-theme"), { recursive: true });

    expect(await runCli(["init", project, "--force", "--no-install"], output)).toBe(0);
    expect(await read(".claude/skills/create-theme/SKILL.md")).toBe(
      await read(".agents/skills/create-theme/SKILL.md"),
    );
  });

  it.each([".agents", ".claude"])(
    "keeps and reports a same-name custom skill in %s",
    async (agent) => {
      const path = `${agent}/skills/create-theme/SKILL.md`;
      await mkdir(dirname(join(project, path)), { recursive: true });
      await writeFile(join(project, path), "custom theme skill");

      expect(await runCli(["init", project, "--force", "--no-install"], output)).toBe(0);
      expect(await read(path)).toBe("custom theme skill");
      expect(output.log).toHaveBeenCalledWith(expect.stringContaining(`Kept ${path}.`));
    },
  );

  it("reports when a separate Claude Code skills link prevents installation there", async () => {
    const outsideSkills = join(temporary, "outside-skills");
    await mkdir(outsideSkills);
    await mkdir(join(project, ".claude"), { recursive: true });
    await symlink(outsideSkills, join(project, ".claude", "skills"), "junction");

    expect(await runCli(["init", project, "--force", "--no-install"], output)).toBe(0);
    expect(output.log).toHaveBeenCalledWith(
      expect.stringContaining("Skipped .claude/skills."),
    );
    expect(await readdir(outsideSkills)).toEqual([]);
  });

  it("creates a music library and uses its licensed loop in the example", async () => {
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);

    expect(await readdir(join(project, "library", "music"))).toEqual([
      "library.json",
      "studio-loop.wav",
    ]);
    const library = JSON.parse(await read("library/music/library.json"));
    const video = JSON.parse(await read("videos/example/video.json"));
    expect(library).toEqual({
      $schema: "../../.schemas/music-library.json",
      tracks: {
        "studio-loop": {
          file: "library/music/studio-loop.wav",
          source: "generated by motion-design-studio",
          license: "Apache-2.0",
          attribution: "motion-design-studio contributors",
          bpm: 80,
        },
      },
    });
    expect(video.musicBeds[0]).toMatchObject({
      trackId: "studio-loop",
      startSeconds: 0,
      endSeconds: 3,
    });
    expect(
      JSON.parse(await read("theme/tokens.json")).$extensions["motion-design-studio"].musicDucking,
    ).toEqual({ $type: "number", $value: 0.65 });
  });

  it("covers the full example video with consecutive beds on the generated track", async () => {
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);
    const video = JSON.parse(await read("videos/example/video.json"));
    const script = JSON.parse(await read("videos/example/script.json"));
    const duration = script.scenes.reduce(
      (seconds: number, scene: { targetDurationSeconds: number }) =>
        seconds + scene.targetDurationSeconds,
      0,
    );

    expect(duration).toBe(5);
    expect(video.musicBeds).toMatchObject([
      { trackId: "studio-loop", startSeconds: 0, endSeconds: 3, fadeOutSeconds: 0 },
      { trackId: "studio-loop", startSeconds: 3, endSeconds: duration, fadeInSeconds: 0 },
    ]);
  });

  it("keeps a user's music library and audio intact when forced", async () => {
    const folder = join(project, "library", "music");
    await mkdir(folder, { recursive: true });
    const libraryPath = "library/music/library.json";
    const original =
      '{ "tracks": { "user-track": { "file": "library/music/studio-loop.wav", "source": "My recording", "license": "All rights reserved" } } }\n';
    await writeFile(join(project, libraryPath), original);
    await writeFile(join(folder, "studio-loop.wav"), "user-provided sample");

    expect(await runCli(["init", project, "--force", "--no-install"], output)).toBe(0);

    expect(await read(libraryPath)).toBe(original);
    expect(await read("library/music/studio-loop.wav")).toBe("user-provided sample");
    expect(JSON.parse(await read("videos/example/video.json"))).not.toHaveProperty("musicBeds");
    expect(output.log).toHaveBeenCalledWith(
      expect.stringContaining("Kept library/music/library.json"),
    );
  });

  it("writes the same playable WAV in two newly initialized projects", async () => {
    const secondProject = join(temporary, "Second Project");
    expect(await runCli(["init", project, "--no-install"], output)).toBe(0);
    expect(await runCli(["init", secondProject, "--no-install"], output)).toBe(0);

    const path = "library/music/studio-loop.wav";
    const audio = await readFile(join(project, path));
    expect(audio).toEqual(await readFile(join(secondProject, path)));
    expect(audio.toString("ascii", 0, 4)).toBe("RIFF");
    expect(audio.readUInt32LE(4)).toBe(audio.length - 8);
    expect(audio.toString("ascii", 8, 16)).toBe("WAVEfmt ");
    expect(audio.readUInt32LE(16)).toBe(16);
    expect(audio.readUInt16LE(20)).toBe(1);
    expect(audio.readUInt16LE(22)).toBe(1);
    expect(audio.readUInt32LE(24)).toBe(24_000);
    expect(audio.readUInt32LE(28)).toBe(48_000);
    expect(audio.readUInt16LE(32)).toBe(2);
    expect(audio.readUInt16LE(34)).toBe(16);
    expect(audio.toString("ascii", 36, 40)).toBe("data");
    expect(audio.readUInt32LE(40)).toBe(144_000);
    expect(audio.length).toBe(44 + 144_000);
    expect(audio.subarray(44).some((byte) => byte !== 0)).toBe(true);
    expect(audio.readInt16LE(44)).toBe(0);
    expect(audio.readInt16LE(audio.length - 2)).toBe(0);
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
    expect(output.log).toHaveBeenCalledWith(
      expect.stringContaining("https://www.remotion.dev/docs/terms-4-0"),
    );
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
