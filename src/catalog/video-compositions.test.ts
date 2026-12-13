import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isValidElement } from "react";
import { type AnyZodObject, Composition, type CompositionProps, registerRoot } from "remotion";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerVideoCompositions, type VideoCompositionProps } from "../runtime/index.js";
import { prepareVideoCompositions } from "./compose.js";

vi.mock("remotion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("remotion")>()),
  registerRoot: vi.fn(),
}));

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

  async function writeVideo(slug: string, contents: string) {
    const directory = join(project, "videos", slug);
    await mkdir(directory);
    await writeFile(join(directory, "video.json"), contents);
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
    await writeVideo("portrait", video(1080, 1920, 24));
    await writeVideo("landscape", video(1920, 1080, 30));

    const { videos, errors } = await prepareVideoCompositions({
      projectDirectory: project,
    });
    registerVideoCompositions(videos, () => null);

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
        const { id, defaultProps, calculateMetadata } = element.props;
        return {
          id,
          ...(await calculateMetadata?.({
            compositionId: id,
            defaultProps,
            props: defaultProps,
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
        durationInFrames: 90,
      },
      {
        id: "portrait",
        width: 1080,
        height: 1920,
        fps: 24,
        durationInFrames: 72,
      },
    ]);
  });

  it("keeps valid videos available and reports errors by file and field", async () => {
    await writeVideo("bad-format", video(0, 1080, 30));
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

  it("rejects an oversized video file and keeps the other videos available", async () => {
    await writeVideo("oversized", video(1080, 1920, 24).padEnd(1024 * 1024 + 1));
    await writeVideo("portrait", video(1080, 1920, 24));

    const { videos, errors } = await prepareVideoCompositions({ projectDirectory: project });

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
