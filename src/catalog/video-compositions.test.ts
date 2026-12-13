import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { type AnyZodObject, Composition, type CompositionProps, registerRoot } from "remotion";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerVideoCompositions,
  useTheme,
  type VideoCompositionProps,
} from "../runtime/index.js";
import { prepareVideoCompositions } from "./compose.js";

vi.mock("remotion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("remotion")>()),
  registerRoot: vi.fn(),
}));

function Scene({ video }: VideoCompositionProps) {
  const { tokens, sounds } = useTheme();
  return createElement(
    "div",
    null,
    `${video.id} ${tokens.color.background.$value.hex} ${sounds.pop.file}`,
  );
}

describe("video compositions", () => {
  let project: string;

  beforeEach(async () => {
    project = await mkdtemp(join(tmpdir(), "mds-video-compositions-"));
    await mkdir(join(project, "videos"));
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await rm(project, { recursive: true, force: true });
  });

  async function writeVideo(slug: string, contents: string, durations = [3]) {
    const directory = join(project, "videos", slug);
    await mkdir(directory);
    await writeFile(join(directory, "video.json"), contents);
    await writeFile(
      join(directory, "script.json"),
      JSON.stringify({
        $schema: "../../.schemas/script.json",
        scenes: durations.map((targetDurationSeconds, index) => ({
          id: `scene-${index + 1}`,
          narration: "",
          intent: "Introduce the video",
          targetDurationSeconds,
          visualNotes: "",
        })),
      }),
    );
  }

  function video(width: number, height: number, fps: number) {
    return JSON.stringify({
      $schema: "../../.schemas/video.json",
      title: "A video",
      format: { width, height },
      fps,
      render: { codec: "h264" },
    });
  }

  it("registers the portrait and landscape videos with their own dimensions, fps and duration", async () => {
    await writeVideo("portrait", video(1080, 1920, 24), [2.01]);
    await writeVideo("landscape", video(1920, 1080, 30), [2, 1.125]);

    const { videos, errors } = await prepareVideoCompositions({
      projectDirectory: project,
    });
    registerVideoCompositions(videos, Scene, {
      tokens: {
        color: {
          $type: "color",
          background: {
            $value: {
              colorSpace: "srgb",
              components: [0, 0, 0],
              hex: "#000000",
            },
          },
          text: {
            $value: {
              colorSpace: "srgb",
              components: [1, 1, 1],
              hex: "#ffffff",
            },
          },
        },
        type: { body: { $type: "fontFamily", $value: ["sans-serif"] } },
        space: {
          inset: { $type: "dimension", $value: { value: 64, unit: "px" } },
        },
        motion: {
          entrance: { $type: "duration", $value: { value: 667, unit: "ms" } },
          linear: { $type: "cubicBezier", $value: [0, 0, 1, 1] },
        },
      },
      sounds: { sounds: { pop: { file: "library/sfx/pop.wav" } } },
    });

    expect(errors).toEqual([]);
    const [[root]] = vi.mocked(registerRoot).mock.calls;
    const elements = root({});
    if (!Array.isArray(elements)) throw new Error("Expected composition elements");
    const metadata = await Promise.all(
      elements.map(async (element: unknown) => {
        if (!isValidElement<CompositionProps<AnyZodObject, VideoCompositionProps>>(element)) {
          throw new Error("Expected a Remotion composition");
        }
        expect(element.type).toBe(Composition);
        if (!("component" in element.props)) throw new Error("Expected a scene component");
        const { id, component, defaultProps, calculateMetadata } = element.props;
        const scene = createElement(component, defaultProps);
        expect(renderToStaticMarkup(scene)).toBe(`<div>${id} #000000 library/sfx/pop.wav</div>`);
        const props = { ...defaultProps, caption: "A custom caption" };
        return {
          id,
          ...(await calculateMetadata?.({
            compositionId: id,
            defaultProps,
            props,
            abortSignal: new AbortController().signal,
            isRendering: true,
          })),
        };
      }),
    );

    expect(metadata).toMatchObject([
      {
        id: "landscape",
        width: 1920,
        height: 1080,
        fps: 30,
        durationInFrames: 94,
        defaultCodec: "h264",
        props: { video: videos[0], caption: "A custom caption" },
      },
      {
        id: "portrait",
        width: 1080,
        height: 1920,
        fps: 24,
        durationInFrames: 49,
        defaultCodec: "h264",
        props: { video: videos[1], caption: "A custom caption" },
      },
    ]);
  });

  it.each([
    { durations: [1.1, 2.2], expectedFrames: 99 },
    { durations: [1e-9], expectedFrames: 1 },
  ])("prepares $expectedFrames frames at 30 fps for scene durations $durations", async ({
    durations,
    expectedFrames,
  }) => {
    await writeVideo("landscape", video(1920, 1080, 30), durations);

    const { videos, errors } = await prepareVideoCompositions({
      projectDirectory: project,
    });

    expect(errors).toEqual([]);
    expect(videos).toMatchObject([{ durationInFrames: expectedFrames }]);
  });

  it("keeps valid videos available and reports errors by file and field", async () => {
    await writeVideo("bad-format", video(1081, 1080, 30));
    await writeVideo("broken-json", "{");
    await writeVideo("portrait", video(1080, 1920, 24));

    const { videos, errors } = await prepareVideoCompositions({
      projectDirectory: project,
    });

    expect(videos.map(({ id }) => id)).toEqual(["portrait"]);
    expect(errors).toMatchObject([
      {
        code: "invalid-video-file",
        path: "videos/bad-format/video.json",
        fields: [{ path: "format.width" }],
      },
      { code: "invalid-video-json", path: "videos/broken-json/video.json" },
    ]);
  });

  it("reports missing, invalid and oversized script durations without dropping valid videos", async () => {
    await writeVideo("invalid-script", video(1080, 1920, 24), [0]);
    await writeVideo("missing-script", video(1080, 1920, 24));
    await rm(join(project, "videos", "missing-script", "script.json"));
    await writeVideo("portrait", video(1080, 1920, 24));
    await writeVideo("unrenderable-script", video(1080, 1920, 24), [Number.MAX_VALUE]);

    const { videos, errors } = await prepareVideoCompositions({
      projectDirectory: project,
    });

    expect(videos.map(({ id }) => id)).toEqual(["portrait"]);
    expect(errors).toEqual([
      {
        code: "invalid-video-script",
        path: "videos/invalid-script/script.json",
      },
      {
        code: "invalid-video-script",
        path: "videos/missing-script/script.json",
      },
      {
        code: "invalid-video-script",
        path: "videos/unrenderable-script/script.json",
      },
    ]);
  });

  it("reports unreadable video files without following a file symlink", async () => {
    const linked = join(project, "videos", "linked");
    await mkdir(linked);
    await writeFile(join(project, "other.json"), video(1080, 1920, 24));
    await symlink(join(project, "other.json"), join(linked, "video.json"), "file");

    await expect(prepareVideoCompositions({ projectDirectory: project })).resolves.toEqual({
      videos: [],
      errors: [{ code: "unreadable-video-file", path: "videos/linked/video.json" }],
    });
  });

  it("reports a symlinked video folder without reading its video file", async () => {
    const target = join(project, "target");
    await mkdir(target);
    await writeFile(join(target, "video.json"), video(1080, 1920, 24));
    await symlink(target, join(project, "videos", "linked"), "dir");

    await expect(prepareVideoCompositions({ projectDirectory: project })).resolves.toEqual({
      videos: [],
      errors: [{ code: "unreadable-video-file", path: "videos/linked/video.json" }],
    });
  });

  it("accepts a UTF-8 byte order mark in a video file", async () => {
    await writeVideo("portrait", `\uFEFF${video(1080, 1920, 24)}`);

    const { videos, errors } = await prepareVideoCompositions({
      projectDirectory: project,
    });

    expect(videos.map(({ id }) => id)).toEqual(["portrait"]);
    expect(errors).toEqual([]);
  });

  it("rejects an oversized video file and keeps the other videos available", async () => {
    await writeVideo("oversized", video(1080, 1920, 24).padEnd(1024 * 1024 + 1));
    await writeVideo("portrait", video(1080, 1920, 24));

    const { videos, errors } = await prepareVideoCompositions({
      projectDirectory: project,
    });

    expect(videos.map(({ id }) => id)).toEqual(["portrait"]);
    expect(errors).toEqual([
      { code: "unreadable-video-file", path: "videos/oversized/video.json" },
    ]);
  });

  it("reports a directory name that cannot be used as a Remotion composition ID", async () => {
    await writeVideo("not_a_slug", video(1080, 1920, 24));

    await expect(prepareVideoCompositions({ projectDirectory: project })).resolves.toEqual({
      videos: [],
      errors: [{ code: "invalid-video-slug", path: "videos/not_a_slug/video.json" }],
    });
  });

  it("reports an unreadable videos directory without exposing its absolute path", async () => {
    await rm(join(project, "videos"), { recursive: true });

    await expect(prepareVideoCompositions({ projectDirectory: project })).resolves.toEqual({
      videos: [],
      errors: [{ code: "unreadable-videos-directory", path: "videos" }],
    });
  });
});
