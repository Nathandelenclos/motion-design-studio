import { mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ComponentProps, createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  type AnyZodObject,
  Composition,
  type CompositionProps,
  registerRoot,
  useCurrentFrame,
} from "remotion";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../cli/run.js";
import { createExampleMusic } from "../music/index.js";
import {
  registerVideoCompositions,
  useTheme,
  useBeatGrid,
  type VideoCompositionProps,
} from "../runtime/index.js";
import { oneSecondWav } from "../../test/fixtures/fake-speech-synthesizer.js";
import { localWordAligner } from "../../test/fixtures/word-aligners.js";
import { composeVoiceAlign, prepareVideoCompositions } from "./compose.js";

vi.mock("remotion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("remotion")>()),
  registerRoot: vi.fn(),
  Sequence: ({ from, durationInFrames, children }: import("remotion").SequenceProps) =>
    createElement("div", { "data-from": from, "data-duration": durationInFrames }, children),
  Html5Audio: ({ src, volume }: ComponentProps<typeof import("remotion").Html5Audio>) =>
    createElement("audio", { src, "data-volume": volume }),
  staticFile: (path: string) => `/bundled/${path}`,
  useCurrentFrame: vi.fn(() => 0),
}));

const tokens = {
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
};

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
    const withNarration = {
      ...videos[0],
      narration: [
        {
          sceneId: "intro",
          path: "videos/landscape/audio/narration-intro.wav",
          startFrame: 60,
          durationInFrames: 30,
        },
      ],
    };
    registerVideoCompositions([withNarration, videos[1]], Scene, {
      tokens,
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
        const markup = renderToStaticMarkup(scene);
        const sceneMarkup = `<div>${id} #000000 library/sfx/pop.wav</div>`;
        const narrationMarkup =
          id === "landscape"
            ? '<div data-from="60" data-duration="30"><audio src="/bundled/videos/landscape/audio/narration-intro.wav"></audio></div>'
            : "";
        expect(markup).toBe(sceneMarkup + narrationMarkup);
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
        props: { video: withNarration, caption: "A custom caption" },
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

  async function writeMusicLibrary(file = "test-tone.wav") {
    const directory = join(project, "library", "music");
    await mkdir(directory, { recursive: true });
    const loop = createExampleMusic();
    await writeFile(join(directory, file), loop.audio);
    await writeFile(
      join(directory, "library.json"),
      JSON.stringify({
        tracks: { "test-tone": { ...loop.track, file: `library/music/${file}` } },
      }),
    );
  }
  const musicBed = {
    trackId: "test-tone",
    startSeconds: 0.5,
    endSeconds: 4,
    fadeInSeconds: 0.2,
    fadeOutSeconds: 0.3,
    volume: 0.8,
  };

  function videoWithMusic(overrides: Partial<typeof musicBed> = {}) {
    return JSON.stringify({
      ...JSON.parse(video(1920, 1080, 30)),
      musicBeds: [{ ...musicBed, ...overrides }],
    });
  }

  it("prepares a library track on the timeline and clips it to the video end", async () => {
    await writeMusicLibrary();
    await writeVideo("landscape", videoWithMusic());

    const { videos, errors } = await prepareVideoCompositions({
      projectDirectory: project,
    });

    expect(errors).toEqual([]);
    expect(videos[0]).toMatchObject({
      musicBeds: [
        {
          file: "library/music/test-tone.wav",
          startFrame: 15,
          endFrame: 90,
          fadeInFrames: 6,
          fadeOutFrames: 9,
          volume: 0.8,
        },
      ],
    });
  });

  it("makes beats available for a placed track without library BPM", async () => {
    await writeMusicLibrary();
    const libraryPath = join(project, "library/music/library.json");
    const library = JSON.parse(await readFile(libraryPath, "utf8"));
    delete library.tracks["test-tone"].bpm;
    await writeFile(libraryPath, JSON.stringify(library));
    await writeVideo("landscape", videoWithMusic());
    const output = { log: vi.fn(), error: vi.fn() };
    expect(await runCli(["beat-grid", "landscape", "--json"], output, project)).toBe(0);
    expect(JSON.parse(output.log.mock.lastCall?.[0])).toMatchObject({
      grids: [{ firstFrame: expect.any(Number), framesPerBeat: expect.any(Number), endFrame: 90 }],
    });
  });

  it("keeps music analysis and the narration fallback in the same composition", async () => {
    await writeMusicLibrary();
    const libraryPath = join(project, "library/music/library.json");
    const library = JSON.parse(await readFile(libraryPath, "utf8"));
    delete library.tracks["test-tone"].bpm;
    await writeFile(libraryPath, JSON.stringify(library));
    await writeVideo("landscape", videoWithMusic());
    const directory = join(project, "videos/landscape");
    const scriptPath = join(directory, "script.json");
    const script = JSON.parse(await readFile(scriptPath, "utf8"));
    script.scenes[0].narration = "Hello world";
    await writeFile(scriptPath, JSON.stringify(script));
    await writeFile(join(project, "motion.json"), "{}");
    await mkdir(join(directory, "audio"));
    await writeFile(join(directory, "audio/narration-scene-1.wav"), oneSecondWav());
    const voice = composeVoiceAlign(() => localWordAligner(async () => []));
    await voice.run({ videoSlug: "landscape" }, { project });
    const { videos } = await prepareVideoCompositions({ projectDirectory: project, videoSlug: "landscape", analyzeMusic: true });
    expect(videos[0]).toMatchObject({
      beatGrids: [{ firstFrame: expect.any(Number), framesPerBeat: expect.any(Number) }],
      warnings: [expect.stringContaining("low-confidence narration alignment")],
    });
  });

  it("warns and trims a steady tone without inventing beats or looping its samples", async () => {
    await writeMusicLibrary();
    const libraryPath = join(project, "library/music/library.json");
    const library = JSON.parse(await readFile(libraryPath, "utf8"));
    delete library.tracks["test-tone"].bpm;
    await writeFile(libraryPath, JSON.stringify(library));
    const wave = createExampleMusic().audio;
    const pcm = new DataView(wave.buffer);
    for (let frame = 0; frame < (wave.length - 44) / 2; frame++) {
      pcm.setInt16(44 + 2 * frame, Math.round(12_000 * Math.sin(2 * Math.PI * 440 * frame / 24_000)), true);
    }
    await writeFile(join(project, "library/music/test-tone.wav"), wave);
    await writeVideo("fit", video(1920, 1080, 30), [4]);
    const output = { log: vi.fn(), error: vi.fn() };
    expect(await runCli(["music-fit", "fit", "--track", "test-tone", "--json"], output, project)).toBe(0);
    expect(output.error).toHaveBeenCalledWith(expect.stringContaining("No beat found"));
    const { fit } = JSON.parse(output.log.mock.lastCall?.[0]);
    expect(fit).not.toHaveProperty("bpm");
    const result = await readFile(join(project, fit.file));
    const stride = result.readUInt16LE(32);
    const rate = result.readUInt32LE(24);
    expect(result.readUInt32LE(40)).toBe(4 * rate * stride);
    expect(result.subarray(44 + 3 * rate * stride).some((byte) => byte !== 0)).toBe(false);
  });

  async function fitTestVideo() {
    await writeMusicLibrary();
    await writeVideo("fit", video(1920, 1080, 30), [15, 15]);
    const output = { log: vi.fn(), error: vi.fn() };
    const args = ["music-fit", "fit", "--track", "test-tone", "--json"];
    const code = await runCli(args, output, project);
    expect(code, JSON.stringify(output.error.mock.calls)).toBe(0);
    const bed = JSON.parse(output.log.mock.lastCall?.[0]);
    await writeFile(join(project, "videos/fit/video.json"), JSON.stringify({
      ...JSON.parse(video(1920, 1080, 30)), musicBeds: [bed],
    }));
    return { args, bed, output };
  }

  it("fits 30 seconds exactly and reuses the same asset when repeated", async () => {
    const { args, bed, output } = await fitTestVideo();
    const audio = await readFile(join(project, bed.fit.file));
    expect(audio.readUInt32LE(40) / audio.readUInt16LE(32)).toBe(30 * audio.readUInt32LE(24));
    expect(bed.fit.bpm).toBe(80);
    expect(await runCli(args, output, project)).toBe(0);
    expect(JSON.parse(output.log.mock.lastCall?.[0])).toEqual(bed);
    expect((await readFile(join(project, bed.fit.file))).equals(audio)).toBe(true);
  });

  it("exposes the fitted beat grid to both a scene and the snap command", async () => {
    const { output } = await fitTestVideo();
    expect(await runCli(["beat-grid", "fit", "--frame", "20", "--json"], output, project)).toBe(0);
    expect(JSON.parse(output.log.mock.lastCall?.[0])).toMatchObject({ snappedFrame: 23 });
    const { videos: [fitted] } = await prepareVideoCompositions({ projectDirectory: project });
    registerVideoCompositions([fitted], () => createElement("span", null, useBeatGrid()[0]?.framesPerBeat), { tokens });
    const [[root]] = vi.mocked(registerRoot).mock.calls;
    const elements = root({});
    const composition = Array.isArray(elements) ? elements[0] : undefined;
    if (!isValidElement<CompositionProps<AnyZodObject, VideoCompositionProps>>(composition) ||
        !("component" in composition.props)) throw new Error("Expected a Remotion composition");
    expect(renderToStaticMarkup(createElement(composition.props.component, composition.props.defaultProps)))
      .toContain("<span>22.5</span>");
  });

  it("marks the fit stale in render preparation and status after a duration change", async () => {
    const { output } = await fitTestVideo();
    const path = join(project, "videos/fit/script.json");
    const script = JSON.parse(await readFile(path, "utf8"));
    script.scenes[1].targetDurationSeconds = 16;
    await writeFile(path, JSON.stringify(script));
    const { videos } = await prepareVideoCompositions({ projectDirectory: project });
    expect(videos[0].durationInFrames).toBe(930);
    expect(videos[0].warnings?.join()).toContain("is stale");
    expect(videos[0].musicBeds).toBeUndefined();
    expect(await runCli(["status", "fit", "--json"], output, project)).toBe(0);
    expect(JSON.parse(output.log.mock.lastCall?.[0]).steps).toContainEqual(expect.objectContaining({
      step: "music", state: "stale", nextCommand: ["music-fit", "--track", "test-tone", "--json", "--mode", "loop", "--boundary", "bar", "fit"],
    }));
    expect(await runCli(["beat-grid", "fit", "--frame", "20", "--json"], output, project)).toBe(0);
    const grid = JSON.parse(output.log.mock.lastCall?.[0]);
    expect(grid.warnings.join()).toContain("is stale");
    expect(grid).not.toHaveProperty("snappedFrame");
  });

  it("reports all fits made stale by an FPS change with their original options", async () => {
    const { bed, output } = await fitTestVideo();
    await writeFile(join(project, "videos/fit/video.json"), JSON.stringify({
      ...JSON.parse(video(1920, 1080, 24)),
      musicBeds: [bed, { ...bed, fit: { ...bed.fit, mode: "trim", boundary: "beat" } }],
    }));
    expect(await runCli(["status", "fit", "--json"], output, project)).toBe(0);
    const { steps } = JSON.parse(output.log.mock.lastCall?.[0]);
    expect(steps.filter((step: { step: string; state: string }) => step.step === "music" && step.state === "stale")
      .map((step: { nextCommand: string[] }) => step.nextCommand)).toEqual([
      ["music-fit", "--track", "test-tone", "--json", "--mode", "loop", "--boundary", "bar", "fit"],
      ["music-fit", "--track", "test-tone", "--json", "--mode", "trim", "--boundary", "beat", "fit"],
    ]);
  });

  it("rejects a linked source without creating a fit or exposing its target", async () => {
    await writeMusicLibrary();
    await writeVideo("fit", video(1920, 1080, 30));
    const file = join(project, "library/music/test-tone.wav");
    const outside = join(project, "outside.wav");
    await rename(file, outside);
    await symlink(outside, file, "file");
    const output = { log: vi.fn(), error: vi.fn() };
    expect(await runCli(["music-fit", "fit", "--track", "test-tone", "--json"], output, project)).toBe(1);
    expect(output.log).not.toHaveBeenCalled();
    expect(JSON.stringify(output.error.mock.calls)).not.toContain(outside);
    expect((await readdir(join(project, "library/music"))).sort()).toEqual(["library.json", "test-tone.wav"]);
  });

  it("burns captions with the theme only during their cue", async () => {
    await writeVideo("landscape", video(1920, 1080, 30));
    const { videos } = await prepareVideoCompositions({ projectDirectory: project });
    registerVideoCompositions([{
      ...videos[0],
      burnSubtitles: true,
      captions: [{ text: "Spoken words", startSeconds: 3 / 30 + 0.2, endSeconds: 1 }],
    }], () => null, { tokens });
    const [[root]] = vi.mocked(registerRoot).mock.calls;
    const elements = root({});
    const composition: unknown = Array.isArray(elements) ? elements[0] : undefined;
    if (!isValidElement<CompositionProps<AnyZodObject, VideoCompositionProps>>(composition) ||
        !("component" in composition.props)) throw new Error("Expected a Remotion composition");
    const { component, defaultProps } = composition.props;
    const renderFrame = (frame: number) => {
      vi.mocked(useCurrentFrame).mockReturnValue(frame);
      return renderToStaticMarkup(createElement(component, defaultProps));
    };
    expect(renderFrame(8)).not.toContain("Spoken words");
    expect(renderFrame(9)).toContain("Spoken words");
    expect(renderFrame(29)).toContain("background-color:#000000");
    expect(renderFrame(30)).not.toContain("Spoken words");
  });

  it("mixes timed effects with narration and ducks the music only during narration", async () => {
    await writeMusicLibrary();
    await mkdir(join(project, "library", "sfx"));
    await writeFile(join(project, "library", "sfx", "click.wav"), createExampleMusic().audio);
    await writeVideo("landscape", JSON.stringify({
      ...JSON.parse(videoWithMusic()),
      soundEffects: [{ path: "library/sfx/click.wav", frame: 28, durationInFrames: 15 }],
    }));
    const { videos } = await prepareVideoCompositions({
      projectDirectory: project,
    });
    const withNarration = {
      ...videos[0],
      narration: [{
        sceneId: "scene-1", path: "videos/landscape/audio/narration-scene-1.wav",
        startFrame: 28, durationInFrames: 5,
      }],
    };

    registerVideoCompositions([withNarration], () => null, {
      tokens: {
        ...tokens,
        $extensions: {
          "motion-design-studio": {
            musicDucking: { $type: "number", $value: 0.75 },
          },
        },
      },
    });

    const [[root]] = vi.mocked(registerRoot).mock.calls;
    const elements = root({});
    const composition = Array.isArray(elements) ? elements[0] : null;
    if (
      !isValidElement<CompositionProps<AnyZodObject, VideoCompositionProps>>(composition) ||
      !("component" in composition.props)
    )
      throw new Error("Expected a Remotion composition");
    const { component, defaultProps } = composition.props;
    const scene = createElement(component, defaultProps);

    vi.mocked(useCurrentFrame).mockReturnValue(13);
    const duringNarration = renderToStaticMarkup(scene);
    expect(duringNarration).toContain('data-from="15" data-duration="75"');
    expect(duringNarration).toContain(
      'src="/bundled/library/music/test-tone.wav" data-volume="0.2"',
    );
    expect(duringNarration).toContain(
      'data-from="28" data-duration="5"><audio src="/bundled/videos/landscape/audio/narration-scene-1.wav"',
    );
    expect(duringNarration).toContain(
      'data-from="28" data-duration="15"><audio src="/bundled/library/sfx/click.wav"',
    );

    vi.mocked(useCurrentFrame).mockReturnValue(18);
    expect(renderToStaticMarkup(scene)).toContain('data-volume="0.8"');
  });

  it("reports an unknown music track without discarding other videos", async () => {
    await writeMusicLibrary();
    await writeVideo("landscape", videoWithMusic({ trackId: "unknown" }));
    await writeVideo("portrait", video(1080, 1920, 30));

    const { videos, errors } = await prepareVideoCompositions({
      projectDirectory: project,
    });

    expect(videos.map(({ id }) => id)).toEqual(["portrait"]);
    expect(errors).toMatchObject([
      {
        code: "invalid-video-file",
        path: "videos/landscape/video.json",
        fields: [{ path: "musicBeds.0.trackId" }],
      },
    ]);
  });

  it("reports a missing audio file for a declared track", async () => {
    await writeMusicLibrary();
    await rm(join(project, "library/music/test-tone.wav"));
    await writeVideo("landscape", videoWithMusic());

    const { videos, errors } = await prepareVideoCompositions({
      projectDirectory: project,
    });

    expect(videos).toEqual([]);
    expect(errors).toMatchObject([
      {
        code: "invalid-music-library",
        path: "library/music/library.json",
        fields: [{ path: "tracks.test-tone.file" }],
      },
    ]);
  });

  it.each([
    ["file", "library/music/../outside.wav"],
    ["source", ""],
    ["license", ""],
  ])("rejects a track with an invalid %s", async (field, invalidValue) => {
    await writeMusicLibrary();
    const libraryPath = join(project, "library/music/library.json");
    const library = JSON.parse(await readFile(libraryPath, "utf8"));
    library.tracks["test-tone"][field] = invalidValue;
    await writeFile(libraryPath, JSON.stringify(library));
    await writeVideo("landscape", videoWithMusic());

    const { videos, errors } = await prepareVideoCompositions({
      projectDirectory: project,
    });

    expect(videos).toEqual([]);
    expect(errors).toMatchObject([
      {
        code: "invalid-music-library",
        path: "library/music/library.json",
        fields: [{ path: `tracks.test-tone.${field}` }],
      },
    ]);
  });

  it.each(["library/music/test-tone.wav", "library/music/library.json", "library"])(
    "rejects a symlink at %s",
    async (path) => {
      await writeMusicLibrary();
      const destination = join(project, path);
      const target = join(project, "outside-library");
      await rename(destination, target);
      await symlink(target, destination, path === "library" ? "junction" : "file");
      await writeVideo("landscape", videoWithMusic());

      const { videos, errors } = await prepareVideoCompositions({ projectDirectory: project });

      expect(videos).toEqual([]);
      expect(errors).toMatchObject([{ code: "invalid-music-library" }]);
    },
  );

  it.each([
    ["missing", "Cannot read the music library file."],
    ["malformed", "Expected valid JSON."],
  ])("reports a %s library with a useful diagnostic", async (problem, message) => {
    if (problem === "malformed") {
      await writeMusicLibrary();
      await writeFile(join(project, "library/music/library.json"), "{");
    }
    await writeVideo("landscape", videoWithMusic());

    const { videos, errors } = await prepareVideoCompositions({ projectDirectory: project });

    expect(videos).toEqual([]);
    expect(errors).toMatchObject([
      {
        code: "invalid-music-library",
        path: "library/music/library.json",
        fields: [{ message }],
      },
    ]);
  });

  it("reports a bed that starts after the end of the video", async () => {
    await writeMusicLibrary();
    await writeVideo("landscape", videoWithMusic({ startSeconds: 3.5 }));

    const { videos, errors } = await prepareVideoCompositions({ projectDirectory: project });

    expect(videos).toEqual([]);
    expect(errors).toMatchObject([
      {
        code: "invalid-video-file",
        fields: [{ path: "musicBeds.0.startSeconds" }],
      },
    ]);
  });

  it("finds a track whose filename has accents and an upper-case extension", async () => {
    await writeMusicLibrary("Été.WAV");
    await writeVideo("landscape", videoWithMusic());

    const { videos, errors } = await prepareVideoCompositions({ projectDirectory: project });

    expect(errors).toEqual([]);
    expect(videos[0].musicBeds?.[0].file).toBe("library/music/Été.WAV");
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

  it("uses cumulative frame boundaries for the scenes of a composition", async () => {
    await writeVideo("landscape", video(1920, 1080, 30), [0.05, 0.05, 0.05]);

    const { videos } = await prepareVideoCompositions({ projectDirectory: project });

    expect(videos).toMatchObject([{
      durationInFrames: 5,
      scenes: [
        { id: "scene-1", from: 0, durationInFrames: 2 },
        { id: "scene-2", from: 2, durationInFrames: 1 },
        { id: "scene-3", from: 3, durationInFrames: 2 },
      ],
    }]);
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
