import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AbsoluteFill } from "remotion";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { readTheme, ThemeProvider, useTheme } from "../runtime/index.js";
import { commands } from "./compose.js";

const skills = ["create-theme", "write-script", "storyboard"] as const;
const shellBlock = /^```sh\n([\s\S]*?)^```/gm;
const cliExample = /(?:^|[\s;&|])motion-design-studio ([a-z-]+)([^\n;&|]*)/gm;

function readSkill(name: (typeof skills)[number]) {
  return readFile(new URL(`../../skills/${name}/SKILL.md`, import.meta.url), "utf8");
}

describe("user-facing skill sources", () => {
  it.each(skills)("%s declares its name and uses shipped catalog commands", async (name) => {
    const source = await readSkill(name);
    expect(source).toMatch(new RegExp(`^---\\nname: ${name}\\ndescription: [^\\n]+\\n---\\n`));
    const examples = [...source.matchAll(shellBlock)].flatMap(([, shell]) => [
      ...shell.matchAll(cliExample),
    ]);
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

  it.each([
    ["create-theme", "theme-write"],
    ["write-script", "script-write"],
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
