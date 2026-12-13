import { z } from "zod";
import studioPackage from "../../../package.json" with { type: "json" };
import { createExampleMusic, musicLibraryPath, musicLibrarySchema } from "../../music/index.js";
import { commentHistorySchema } from "../../review/index.js";
import { scriptSchema } from "../../script/index.js";
import { musicDuckingSetting, themeSoundsSchema, themeTokensSchema } from "../../theme/index.js";
import { type ProjectManifest, projectFormatVersion } from "../domain/project-manifest.js";
import type { ProjectContents } from "./ports/project-directory.js";
import { videoFileSchema } from "./video-file.js";

const projectSchema = z.strictObject({
  $schema: z.string(),
  name: z.string().regex(/\S/),
  formatVersion: z.literal(projectFormatVersion),
  budget: z.strictObject({ usdMicros: z.int().nonnegative() }).optional(),
});
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export function projectTemplate(
  manifest: ProjectManifest,
  release: { name: string; version: string; private?: boolean } = studioPackage,
): ProjectContents {
  const loop = createExampleMusic();
  const productShotDurationSeconds = 2;
  const exampleVideoPath = "videos/example/video.json";
  const exampleVideo = {
    $schema: "../../.schemas/video.json",
    title: "Hello, motion",
    format: { width: 1920, height: 1080 },
    fps: 30,
    render: { codec: "h264" },
  };
  const bed = { trackId: loop.id, volume: 0.3 };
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
    exampleMusic: {
      audio: { path: loop.track.file, content: loop.audio },
      library: {
        path: musicLibraryPath,
        content: json(
          musicLibrarySchema.parse({
            $schema: "../../.schemas/music-library.json",
            tracks: { [loop.id]: loop.track },
          }),
        ),
      },
      video: {
        path: exampleVideoPath,
        content: json(
          videoFileSchema.parse({
            ...exampleVideo,
            musicBeds: [
              { ...bed, startSeconds: 0, endSeconds: loop.durationSeconds, fadeInSeconds: 0.15 },
              {
                ...bed,
                startSeconds: loop.durationSeconds,
                endSeconds: loop.durationSeconds + productShotDurationSeconds,
                fadeOutSeconds: 0.4,
              },
            ],
          }),
        ),
      },
    },
    files: {
      "motion.json": json(projectSchema.parse({ $schema: "./.schemas/motion.json", ...manifest })),
      "theme/tokens.json": json(
        themeTokensSchema.parse({
          $schema: "../.schemas/theme.json",
          $extensions: {
            "motion-design-studio": {
              musicDucking: musicDuckingSetting.parse(undefined),
            },
          },
          color: {
            $type: "color",
            background: {
              $value: {
                colorSpace: "srgb",
                components: [0.063, 0.102, 0.18],
                hex: "#101a2e",
              },
            },
            accent: {
              $value: {
                colorSpace: "srgb",
                components: [0.25, 0.57, 0.78],
                hex: "#4091c7",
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
            camera: { $type: "cubicBezier", $value: [0.22, 1, 0.36, 1] },
          },
        }),
      ),
      "theme/sounds.json": json(
        themeSoundsSchema.parse({
          $schema: "../.schemas/theme-sounds.json",
          sounds: {},
        }),
      ),
      [exampleVideoPath]: json(videoFileSchema.parse(exampleVideo)),
      "videos/example/script.json": json(
        scriptSchema.parse({
          $schema: "../../.schemas/script.json",
          scenes: [
            {
              id: "intro",
              narration: "",
              intent: "Introduce the example project.",
              targetDurationSeconds: loop.durationSeconds,
              visualNotes: "Fade in the title against the theme background.",
            },
            {
              id: "product-shot",
              narration: "",
              intent: "Show how the project theme carries through to a 3D scene.",
              targetDurationSeconds: productShotDurationSeconds,
              visualNotes: "Move the camera toward a compact speaker under a studio key light.",
            },
          ],
        }),
      ),
      ".schemas/comments.json": json(z.toJSONSchema(commentHistorySchema)),
      ".schemas/music-library.json": json(z.toJSONSchema(musicLibrarySchema)),
      ".schemas/motion.json": json(z.toJSONSchema(projectSchema)),
      ".schemas/theme.json": json(z.toJSONSchema(themeTokensSchema)),
      ".schemas/theme-sounds.json": json(z.toJSONSchema(themeSoundsSchema)),
      ".schemas/video.json": json(z.toJSONSchema(videoFileSchema, { io: "input" })),
      ".schemas/script.json": json(z.toJSONSchema(scriptSchema)),
      "videos/example/scenes/intro.tsx": introScene,
      "videos/example/scenes/product-shot.tsx": productShotScene,
      "videos/example/brief.md":
        "# Hello, motion\n\nIntroduce the project with a title and a 3D product shot.\n",
      "AGENTS.md":
        "# Project instructions\n\nLook in `.agents/skills/` for motion-design-studio and Remotion skills.\n",
      "CLAUDE.md":
        "@AGENTS.md\n\nClaude Code reads the shared skills through `.claude/skills/`, which links to `.agents/skills/` in new projects.\n",
      ".gitignore":
        "node_modules/\n.mds/*\n!.mds/costs.jsonl\nvideos/*/out/\n.env\n.env.*\n" +
        "/.agents/skills/remotion-*/\n/.claude/skills/remotion-*/\n",
      "package.json": json({
        name: "motion-project",
        private: true,
        type: "module",
        scripts: { dev: "motion-design-studio studio" },
        dependencies: {
          ...(release.private
            ? {}
            : {
                [release.name]: release.version,
                "@remotion/player": studioPackage.devDependencies["@remotion/player"],
              }),
          "@react-three/fiber": studioPackage.devDependencies["@react-three/fiber"],
          "@remotion/three": studioPackage.devDependencies["@remotion/three"],
          remotion: studioPackage.devDependencies.remotion,
          react: "19.1.10",
          "react-dom": "19.1.10",
          three: studioPackage.devDependencies.three,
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

const productShotScene = `import { useThree } from "@react-three/fiber";
import { ThreeCanvas } from "@remotion/three";
import { useLayoutEffect } from "react";
import { usePixelDensity, useVideoConfig } from "remotion";
import { useProductShot } from "motion-design-studio/runtime";

function ProductCamera({ position }: { position: [number, number, number] }) {
  const camera = useThree((state) => state.camera);
  const invalidate = useThree((state) => state.invalidate);
  const [x, y, z] = position;

  useLayoutEffect(() => {
    camera.position.set(x, y, z);
    camera.lookAt(0, 0, 0);
    invalidate();
  }, [camera, invalidate, x, y, z]);

  return null;
}

export default function ProductShot() {
  const { width, height } = useVideoConfig();
  const shot = useProductShot();
  const pixelDensity = usePixelDensity();

  return (
    <ThreeCanvas width={width} height={height} dpr={pixelDensity} frameloop="demand" camera={{ fov: shot.camera.fov }}>
      <ProductCamera position={shot.camera.position} />
      <color attach="background" args={[shot.background]} />
      <ambientLight {...shot.ambientLight} />
      <directionalLight {...shot.keyLight} />
      <mesh>
        <boxGeometry args={[2, 1.1, 0.6]} />
        <meshStandardMaterial {...shot.material} />
      </mesh>
      {[-0.53, 0.53].map((x) => (
        <mesh key={x} position={[x, 0, 0.32]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.39, 0.39, 0.1, 48]} />
          <meshStandardMaterial color={shot.background} roughness={0.85} />
        </mesh>
      ))}
    </ThreeCanvas>
  );
}
`;
