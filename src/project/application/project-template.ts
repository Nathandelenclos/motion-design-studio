import { z } from "zod";
import studioPackage from "../../../package.json" with { type: "json" };
import { type ProjectManifest, projectFormatVersion } from "../domain/project-manifest.js";
import type { ProjectContents } from "./ports/project-directory.js";

const projectSchema = z.strictObject({
  $schema: z.string(),
  name: z.string().regex(/\S/),
  formatVersion: z.literal(projectFormatVersion),
});
const channel = z.number().min(0).max(1);
const color = z.strictObject({
  $value: z.strictObject({
    colorSpace: z.literal("srgb"),
    components: z.tuple([channel, channel, channel]),
    hex: z.string().regex(/^#[0-9a-f]{6}$/i),
  }),
});
const themeSchema = z.looseObject({
  $schema: z.string(),
  color: z.looseObject({
    $type: z.literal("color"),
    background: color,
    text: color,
  }),
});
const videoSchema = z.strictObject({
  $schema: z.string(),
  title: z.string().min(1),
  format: z.strictObject({
    width: z.int().positive(),
    height: z.int().positive(),
  }),
  fps: z.int().positive(),
  render: z.strictObject({ codec: z.literal("h264") }),
});
const scriptSchema = z.strictObject({
  $schema: z.string(),
  scenes: z.array(
    z.strictObject({
      id: z.string().regex(/^[a-z0-9-]+$/),
      narration: z.string(),
      intent: z.string(),
      targetDurationSeconds: z.number().positive(),
      visualNotes: z.string(),
    }),
  ),
});

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export function projectTemplate(
  manifest: ProjectManifest,
  release: { name: string; version: string; private?: boolean } = studioPackage,
): ProjectContents {
  return {
    directories: [
      ".agents",
      ".agents/skills",
      ".claude",
      ".mds",
      ".schemas",
      "assets",
      "assets/fonts",
      "assets/images",
      "assets/svg",
      "assets/models",
      "library",
      "library/music",
      "library/sfx",
      "theme",
      "videos",
      "videos/example",
      "videos/example/scenes",
      "videos/example/audio",
      "videos/example/physics",
      "videos/example/out",
    ],
    files: {
      "motion.json": json(projectSchema.parse({ $schema: "./.schemas/motion.json", ...manifest })),
      "theme/tokens.json": json(
        themeSchema.parse({
          $schema: "../.schemas/theme.json",
          color: {
            $type: "color",
            background: {
              $value: {
                colorSpace: "srgb",
                components: [0.063, 0.102, 0.18],
                hex: "#101a2e",
              },
            },
            text: {
              $value: {
                colorSpace: "srgb",
                components: [0.937, 0.965, 1],
                hex: "#eff6ff",
              },
            },
          },
          type: { body: { $type: "fontFamily", $value: ["system-ui", "sans-serif"] } },
          space: { inset: { $type: "dimension", $value: { value: 64, unit: "px" } } },
          motion: {
            entrance: { $type: "duration", $value: { value: 667, unit: "ms" } },
            linear: { $type: "cubicBezier", $value: [0, 0, 1, 1] },
          },
        }),
      ),
      "videos/example/video.json": json(
        videoSchema.parse({
          $schema: "../../.schemas/video.json",
          title: "Hello, motion",
          format: { width: 1920, height: 1080 },
          fps: 30,
          render: { codec: "h264" },
        }),
      ),
      "videos/example/script.json": json(
        scriptSchema.parse({
          $schema: "../../.schemas/script.json",
          scenes: [
            {
              id: "intro",
              narration: "",
              intent: "Introduce the example project.",
              targetDurationSeconds: 3,
              visualNotes: "Fade in the title against the theme background.",
            },
          ],
        }),
      ),
      ".schemas/motion.json": json(z.toJSONSchema(projectSchema)),
      ".schemas/theme.json": json(z.toJSONSchema(themeSchema)),
      ".schemas/video.json": json(z.toJSONSchema(videoSchema)),
      ".schemas/script.json": json(z.toJSONSchema(scriptSchema)),
      "videos/example/scenes/intro.tsx": introScene,
      "videos/example/brief.md":
        "# Hello, motion\n\nIntroduce the project with a single title in three seconds.\n",
      "AGENTS.md":
        "# Project instructions\n\nLook in `.agents/skills/` for motion-design-studio skills.\n",
      "CLAUDE.md":
        "@AGENTS.md\n\nClaude Code reads the shared skills through `.claude/skills/`, which links to `.agents/skills/` in new projects.\n",
      ".gitignore": "node_modules/\n.mds/*\n!.mds/costs.jsonl\nvideos/*/out/\n.env\n.env.*\n",
      "package.json": json({
        name: "motion-project",
        private: true,
        type: "module",
        dependencies: {
          ...(release.private ? {} : { [release.name]: release.version }),
          remotion: "4.0.549",
          react: "19.1.10",
          "react-dom": "19.1.10",
        },
      }),
    },
  };
}

const introScene = `import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import tokens from "../../../theme/tokens.json";

export default function Intro() {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, 20], [0, 1], { extrapolateRight: "clamp" });

  return (
    <AbsoluteFill style={{
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: tokens.color.background.$value.hex,
      color: tokens.color.text.$value.hex,
      fontFamily: tokens.type.body.$value.join(", "),
      fontSize: 112,
    }}>
      <h1 style={{ fontSize: "inherit", opacity }}>Hello, motion</h1>
    </AbsoluteFill>
  );
}
`;
