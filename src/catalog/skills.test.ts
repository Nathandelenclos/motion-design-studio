import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AbsoluteFill } from "remotion";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { readTheme, ThemeProvider, useTheme } from "../runtime/index.js";
import { commands } from "./compose.js";

const sourceDirectory = new URL("../../skills/", import.meta.url);
const skills = (await readdir(sourceDirectory, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const shellBlock = /^```(?:sh|bash|shell|zsh)\n([\s\S]*?)^```/gm;
const inlineCommand = /`((?:npm exec --offline -- )?motion-design-studio [^`\n]+)`/g;
const cliExample = /(?:^|[\s;&|])motion-design-studio ([a-z][a-z0-9-]*)(?=\s|$)([^\n;&|]*)/gm;

function readSkill(name: string) {
  return readFile(new URL(`${name}/SKILL.md`, sourceDirectory), "utf8");
}

describe("user-facing skill sources", () => {
  it("includes each skill in the npm tarball", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mds-pack-"));
    try {
      const pack = [
        "pack",
        "--offline",
        "--ignore-scripts",
        "--json",
        "--pack-destination",
        directory,
      ];
      const options = {
        cwd: fileURLToPath(new URL("../../", import.meta.url)),
        encoding: "utf8" as const,
      };
      const output =
        process.platform === "win32"
          ? execFileSync(
              process.execPath,
              [
                join(
                  dirname(process.execPath),
                  "node_modules/npm/bin/npm-cli.js",
                ),
                ...pack,
              ],
              options,
            )
          : execFileSync("npm", pack, options);
      const [{ files }] = JSON.parse(output) as [{ files: { path: string }[] }];
      expect(skills).toEqual(
        expect.arrayContaining([
          "create-theme",
          "write-script",
          "storyboard",
          "render",
          "check",
          "create-video",
          "voice",
          "apply-comments",
          "bake",
        ]),
      );
      expect(
        files
          .map(({ path }) => path)
          .filter((path) => path.startsWith("skills/"))
          .sort(),
      ).toEqual(skills.map((name) => `skills/${name}/SKILL.md`).sort());
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it.each(skills)("%s declares valid skill frontmatter", async (name) => {
    const source = await readSkill(name);
    const frontmatter = source.match(
      /^---\nname: ([a-z0-9]+(?:-[a-z0-9]+)*)\ndescription: ([A-Za-z][^\n]*)\n---\n/,
    );
    expect(frontmatter?.[1]).toBe(name);
    expect(name.length).toBeLessThanOrEqual(64);
    const description = frontmatter?.[2] ?? "";
    expect(description.trim().length).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(description).not.toMatch(/:(?:\s|$)|\s#|\t/);
  });

  it.each(skills)("%s invokes shipped catalog commands", async (name) => {
    const source = await readSkill(name);
    const snippets = [...source.matchAll(shellBlock), ...source.matchAll(inlineCommand)];
    const examples = snippets.flatMap(([, snippet]) => [...snippet.matchAll(cliExample)]);
    expect(examples.length).toBeGreaterThan(0);
    for (const [, command, args] of examples) {
      expect(Object.hasOwn(commands, command)).toBe(true);
      const entry = commands[command as keyof typeof commands];
      for (const flag of args.matchAll(/--([a-z-]+)/g)) {
        expect(
          Object.hasOwn(entry.cli.flags, flag[1]) || (flag[1] === "json" && entry.cli.json),
        ).toBe(true);
      }
    }
  });

  it("runs the comment skill from the project package and streams both JSON requests", async () => {
    const source = await readSkill("apply-comments");
    const snippets = [...source.matchAll(shellBlock)].map(([, shell]) => shell.trim());
    expect(snippets).toEqual([
      'npm exec --offline -- motion-design-studio comments --input-json - --json < "$selector"',
      'npm exec --offline -- motion-design-studio comments-resolve --input-json - --json < "$request"',
    ]);
  });

  it("references packaged skills from the create-video workflow", async () => {
    const source = await readSkill("create-video");
    const references = [...source.matchAll(/\]\(\.\.\/([^/]+)\/SKILL\.md\)/g)];
    expect(references).toHaveLength(7);
    expect(references.map(([, name]) => name)).toContain("check");
    for (const [, name] of references) expect(skills).toContain(name);
  });

  it("requires the author to inspect the contact sheet before declaring the video complete", async () => {
    const source = await readSkill("check");
    expect(source).toMatch(/open the PNG at `contactSheet` and inspect each\s+scene before declaring the video complete/i);
  });

  it.each([
    ["create-theme", "theme-write"],
    ["write-script", "script-write"],
    ["apply-comments", "comments-resolve"],
  ] as const)("%s provides schema-valid request examples", async (name, command) => {
    const source = await readSkill(name);
    const examples = [...source.matchAll(/^```json\n([\s\S]*?)^```/gm)];
    expect(examples).toHaveLength(name === "create-theme" ? 2 : 1);
    for (const [, input] of examples) {
      const request = JSON.parse(input);
      expect(commands[command].inputSchema.safeParse(request).success).toBe(true);
      expect(request.expectedRevision).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it.each([
    ["create-theme", "theme tokens --json", "theme sounds --json", "theme-write"],
    ["write-script", 'script "$video_slug" --with-revision --json', undefined, "script-write"],
  ] as const)(
    "%s reads the current document before preparing a replacement",
    async (name, read, second, write) => {
      const source = await readSkill(name);
      const examples = [...source.matchAll(shellBlock)].map(([, shell]) => shell).join("\n");
      const writeIndex = examples.indexOf(`motion-design-studio ${write} `);
      expect(writeIndex).toBeGreaterThan(0);
      for (const invocation of second ? [read, second] : [read]) {
        const readIndex = examples.indexOf(`motion-design-studio ${invocation}`);
        expect(readIndex).toBeGreaterThanOrEqual(0);
        expect(readIndex).toBeLessThan(writeIndex);
      }
      expect(source).toContain("Use the revision from that read as `expectedRevision`");
    },
  );

  it("renders the storyboard placeholder using theme tokens and escaped scene text", async () => {
    const source = await readSkill("storyboard");
    const example = source.match(/^```tsx\n([\s\S]*?)^```/m)?.[1];
    if (!example) throw new Error("Missing storyboard example");
    const sceneText = 'Say "<hello>" & keep going.';
    const authored = example.replace(
      '"Replace this with the scene text."',
      JSON.stringify(sceneText),
    );
    const { outputText } = ts.transpileModule(authored, {
      compilerOptions: {
        jsx: ts.JsxEmit.React,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
    });
    const sceneModule: { default?: ComponentType } = {};
    const imports: Record<string, unknown> = {
      react: { createElement },
      remotion: { AbsoluteFill },
      "motion-design-studio/runtime": { useTheme },
    };
    new Function("exports", "require", outputText)(sceneModule, (name: string) => imports[name]);

    if (!sceneModule.default) throw new Error("Missing default scene component");
    const directory = await mkdtemp(join(tmpdir(), "mds-storyboard-"));
    const project = join(directory, "project");
    try {
      await commands.init.run({ directory: project, install: false });
      const theme = readTheme(
        JSON.parse(await readFile(join(project, "theme/tokens.json"), "utf8")),
      );
      const props = { theme, children: createElement(sceneModule.default) };
      const html = renderToStaticMarkup(createElement(ThemeProvider, props));
      expect(html).toContain("Say &quot;&lt;hello&gt;&quot; &amp; keep going.");
      expect(html).toContain("background-color:#101a2e");
      expect(html).toContain("color:#eff6ff");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
