import { z } from "zod";
import studioPackage from "../../../package.json" with { type: "json" };
import { scriptSchema } from "../../script/index.js";
import { themeSoundsSchema, themeTokensSchema } from "../../theme/index.js";
import { type ProjectManifest, projectFormatVersion } from "../domain/project-manifest.js";
import type { ProjectContents } from "./ports/project-directory.js";

const projectSchema = z.strictObject({
  $schema: z.string(),
  name: z.string().regex(/\S/),
  formatVersion: z.literal(projectFormatVersion),
  budget: z.strictObject({ usdMicros: z.int().nonnegative() }).optional(),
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
        themeTokensSchema.parse({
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
          type: {
            body: { $type: "fontFamily", $value: ["system-ui", "sans-serif"] },
          },
          space: {
            inset: { $type: "dimension", $value: { value: 64, unit: "px" } },
          },
          motion: {
            entrance: { $type: "duration", $value: { value: 667, unit: "ms" } },
            linear: { $type: "cubicBezier", $value: [0, 0, 1, 1] },
          },
        }),
      ),
      "theme/sounds.json": json(
        themeSoundsSchema.parse({
          $schema: "../.schemas/theme-sounds.json",
          sounds: {},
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
      ".schemas/theme.json": json(z.toJSONSchema(themeTokensSchema)),
      ".schemas/theme-sounds.json": json(z.toJSONSchema(themeSoundsSchema)),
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

const introScene = `import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { useTheme } from "motion-design-studio/runtime";

export default function Intro() {
  const { tokens } = useTheme();
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { value, unit } = tokens.motion.entrance.$value;
  const entranceFrames = Math.max(1, Math.round(value * fps * (unit === "ms" ? 0.001 : 1)));
  const opacity = interpolate(frame, [0, entranceFrames], [0, 1], {
    easing: Easing.bezier(...tokens.motion.linear.$value),
    extrapolateRight: "clamp",
  });
  const inset = tokens.space.inset.$value;
  const body = tokens.type.body.$value;

  return (
    <AbsoluteFill style={{
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: tokens.color.background.$value.hex,
      color: tokens.color.text.$value.hex,
      fontFamily: typeof body === "string" ? body : body.join(", "),
      padding: inset.value + inset.unit,
      fontSize: 112,
    }}>
      <h1 style={{ fontSize: "inherit", opacity }}>Hello, motion</h1>
    </AbsoluteFill>
  );
}
`;
