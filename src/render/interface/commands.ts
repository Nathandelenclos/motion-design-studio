import { beatGridSchema } from "../../music/index.js";
import { z } from "zod";
import { loudnessPresets, musicDuckingRanges } from "../../mix/index.js";
import { soundEffectFilePattern } from "../../shared/index.js";
import { CommandError, studioCommand } from "../../catalog/command.js";
import { pipelineStates } from "../../project/index.js";
import { RenderError, type ReportRenderProgress } from "../application/ports/video-renderer.js";
import type { PreviewVideo } from "../application/ports/preview-bundler.js";
import type { CheckVideoUseCase } from "../application/use-cases/check-video.js";
import type { ReadVideoStatusUseCase } from "../application/use-cases/read-video-status.js";
import { type ReadVideoStatusSummaryUseCase, studioPipelineSteps } from "../application/use-cases/read-video-status-summary.js";
import {
  compositionIdPattern,
  type PrepareVideoCompositionsUseCase,
  type VideoComposition,
} from "../application/use-cases/prepare-video-compositions.js";
import type { RenderVideoUseCase } from "../application/use-cases/render-video.js";
import type { CancelRenderJobUseCase } from "../application/use-cases/cancel-render-job.js";
import type { ReadRenderQueueUseCase } from "../application/use-cases/read-render-queue.js";
import { studioRenderJobId, studioRenderQueueSchema } from "./render-queue-wire.js";

export { studioRenderQueueLimits, studioRenderQueueSchema } from "./render-queue-wire.js";

export function studioRenderQueueCommands(cancel: CancelRenderJobUseCase, read: ReadRenderQueueUseCase) {
  const empty = z.strictObject({});
  return {
    "render-cancel": {
      requiresOrigin: true,
      ...studioCommand(
        "Cancel a render job from this launch", ["runs-code"], z.strictObject({ id: studioRenderJobId }),
        z.strictObject({ status: z.enum(["canceled", "cancel-requested", "unchanged"]) }),
        async (input) => {
          const status = cancel.execute(input);
          if (status === "unknown-job") throw new CommandError("not-found", "Render job not found.");
          return { status };
        },
      ),
    },
    "render-queue": {
      requiresOrigin: true,
      description: "Read the render queue",
      effects: ["read"] as const,
      inputSchema: empty,
      outputSchema: studioRenderQueueSchema,
      async run(input: unknown) {
        if (!empty.safeParse(input).success) throw new CommandError("invalid-input", "Invalid command input.");
        return studioRenderQueueSchema.parse({ schemaVersion: 1, ...read.execute() });
      },
    },
  };
}

const inputSchema = z.strictObject({
  videoSlug: z.string().max(255).regex(compositionIdPattern),
  subtitles: z.enum(["burn", "srt", "both"]).optional(),
  loudnessPreset: z.enum(loudnessPresets).optional(),
});
const outputSchema = z.strictObject({
  path: z.string(),
  durationSeconds: z.number().positive(),
  subtitlesPath: z.string().optional(),
  warnings: z.array(z.string()).optional(),
});

const statusInputSchema = inputSchema.pick({ videoSlug: true });

export function statusCommand(status: ReadVideoStatusUseCase) {
  const outputSchema = z.strictObject({
    videoSlug: z.string(),
    steps: z.array(z.strictObject({
      step: z.string(),
      sceneId: z.string().optional(),
      simulation: z.string().optional(),
      state: z.enum(pipelineStates),
      reason: z.string(),
      nextCommand: z.array(z.string()).nullable(),
    })),
  });
  return {
    name: "status" as const,
    description: "Report which video pipeline steps are fresh, stale, or missing",
    inputSchema: statusInputSchema,
    outputSchema,
    effects: ["read"] as const,
    mcpRead: true as const,
    cli: { positional: "videoSlug", usage: "status <video> [--json]", flags: {}, json: true },
    async run(input: unknown, { projectRoot }: { projectRoot: string }) {
      const parsed = statusInputSchema.safeParse(input);
      if (!parsed.success) throw new CommandError("invalid-input", "Provide a video slug.");
      try {
        return outputSchema.parse(await status.execute({ projectDirectory: projectRoot, ...parsed.data }));
      } catch (error) {
        if (error instanceof RenderError) throw new CommandError(error.code, error.message);
        throw new CommandError("internal", "Could not read the video status.");
      }
    },
  };
}

export function studioVideoStatusCommand(status: ReadVideoStatusSummaryUseCase, projectDirectory: string) {
  const state = z.enum(pipelineStates);
  return studioCommand(
    "Read the selected video's pipeline status",
    ["read"],
    statusInputSchema,
    z.strictObject({
      videoSlug: statusInputSchema.shape.videoSlug,
      script: state,
      voice: state,
      music: state,
      review: state,
      render: state,
      nextStep: z.enum(studioPipelineSteps).nullable(),
    }),
    async ({ videoSlug }) => {
      try {
        return await status.execute({ projectDirectory, videoSlug });
      } catch (error) {
        if (error instanceof RenderError && error.code === "not-found") {
          throw new CommandError("not-found", "Video not found.");
        }
        throw error;
      }
    },
  );
}

export function renderCommand(renderVideo: RenderVideoUseCase) {
  return {
    name: "render" as const,
    description: "Render a video to MP4 or GIF",
    inputSchema,
    outputSchema,
    effects: ["runs-code", "write-project-files"] as const,
    cli: {
      positional: "videoSlug",
      usage: `render <video> [--subtitles burn|srt|both] [--loudness-preset ${loudnessPresets.join("|")}] [--json]`,
      flags: {
        subtitles: { type: "string" as const },
        "loudness-preset": { type: "string" as const },
      },
      json: true,
    },
    async run(
      input: unknown,
      context: {
        projectDirectory: string;
        reportProgress?: ReportRenderProgress;
      },
    ) {
      const parsed = inputSchema.safeParse(input);
      if (!parsed.success) {
        if (parsed.error.issues[0]?.path[0] === "loudnessPreset") {
          throw new CommandError("invalid-input", `Choose ${loudnessPresets.join(", ")} for --loudness-preset.`);
        }
        throw new CommandError(
          "invalid-input",
          parsed.error.issues[0]?.path[0] === "subtitles"
            ? "Choose burn, srt or both for --subtitles."
            : "Provide a video slug such as example or launch-demo.",
        );
      }
      try {
        return outputSchema.parse(await renderVideo.execute({ ...context, ...parsed.data }));
      } catch (error) {
        if (error instanceof RenderError) throw new CommandError(error.code, error.message);
        throw new CommandError("internal", "Could not render the video.");
      }
    },
  };
}

const checkInput = inputSchema.pick({ videoSlug: true });
const checkOutput = z.strictObject({
  stills: z.array(z.strictObject({ sceneId: z.string(), frame: z.int().nonnegative(), path: z.string() })),
  contactSheet: z.string(),
  loudnessLufs: z.number().nullable(),
  truePeakDbtp: z.number().nullable(),
});

export function checkCommand(checkVideo: CheckVideoUseCase) {
  return {
    name: "check" as const,
    description: "Check a video and render its contact sheet",
    inputSchema: checkInput,
    outputSchema: checkOutput,
    effects: ["runs-code", "write-project-files"] as const,
    cli: {
      positional: "videoSlug",
      usage: "check <video> [--json]",
      flags: {},
      json: true,
    },
    async run(
      input: unknown,
      context: {
        projectDirectory: string;
        reportProgress?: ReportRenderProgress;
      },
    ) {
      const parsed = checkInput.safeParse(input);
      if (!parsed.success) {
        throw new CommandError(
          "invalid-input",
          "Provide a video slug such as example or launch-demo.",
        );
      }
      try {
        return checkOutput.parse(await checkVideo.execute({ ...context, ...parsed.data }));
      } catch (error) {
        if (error instanceof RenderError) throw new CommandError(error.code, error.message);
        throw new CommandError("internal", "Could not check the video.");
      }
    },
  };
}

const video = z.strictObject({
  id: z.string(),
  title: z.string(),
  format: z.strictObject({
    width: z.int().positive(),
    height: z.int().positive(),
  }),
  fps: z.int().positive(),
  codec: z.enum(["h264", "gif"]),
  durationInFrames: z.int().positive(),
});
const fileError = z.strictObject({
  code: z.enum([
    "unreadable-videos-directory",
    "unreadable-video-file",
    "invalid-video-slug",
    "invalid-video-json",
    "invalid-video-file",
    "invalid-music-library",
    "invalid-video-script",
  ]),
  path: z.string(),
  fields: z.array(z.strictObject({ path: z.string(), message: z.string() })).optional(),
});
function videoMetadata({ id, title, format, fps, codec, durationInFrames }: VideoComposition) {
  return { id, title, format, fps, codec, durationInFrames };
}

const scene = z.strictObject({
  id: z.string(),
  from: z.int().nonnegative(),
  duration: z.int().nonnegative(),
  wordTimings: z.array(z.strictObject({
    word: z.string(),
    startSeconds: z.number().nonnegative(),
    endSeconds: z.number().positive(),
  })).optional(),
});
const audioPlacement = {
  label: z.string(),
  path: z.string(),
  from: z.int().nonnegative(),
  duration: z.int().positive(),
};
const audioTrackItem = z.discriminatedUnion("track", [
  z.strictObject({ ...audioPlacement, track: z.literal("narration") }),
  z.strictObject({ ...audioPlacement, path: z.string().regex(soundEffectFilePattern), track: z.literal("sound-effects") }),
  z.strictObject({
    ...audioPlacement,
    track: z.literal("music"),
    ducking: z.array(z.strictObject({ start: z.int().nonnegative(), end: z.int().positive() })),
  }),
]);
const manifest = z.object({ name: z.string().regex(/\S/) });

export function studioVideoCommands({
  prepare,
  readManifest,
  readThemeFiles,
  prepareBundle,
}: {
  prepare(videoSlug?: string): ReturnType<PrepareVideoCompositionsUseCase["execute"]>;
  readManifest(): Promise<unknown>;
  readThemeFiles(): Promise<{ tokens: unknown; sounds: unknown }>;
  prepareBundle(video: PreviewVideo): Promise<string>;
}) {
  return {
    "studio-project": studioCommand(
      "List project videos and video file diagnostics",
      ["read"],
      z.strictObject({}),
      z.strictObject({
        name: z.string(),
        videos: z.array(video),
        errors: z.array(fileError),
      }),
      async () => {
        const { videos, errors } = await prepare();
        const parsed = manifest.safeParse(await readManifest().catch(() => undefined));
        return {
          name: parsed.success ? parsed.data.name : "Project",
          videos: videos.map(videoMetadata),
          errors: errors.map((error) =>
            "fields" in error ? { ...error, fields: [...error.fields] } : error,
          ),
        };
      },
    ),
    "studio-preview": studioCommand(
      "Prepare the selected video to run in the preview iframe",
      ["runs-code"],
      z.strictObject({ video: z.string().max(255).regex(compositionIdPattern) }),
      z.strictObject({
        video,
        url: z.url(),
        scenes: z.array(scene),
        beatGrids: z.array(beatGridSchema).optional(),
        warnings: z.array(z.string()).optional(),
        audio: z.array(audioTrackItem),
        tokens: z.unknown(),
        sounds: z.unknown(),
      }),
      async ({ video: id }) => {
        const project = await prepare(id);
        const selected = project.videos.find((video) => video.id === id);
        if (!selected) throw new CommandError("not-found", "Video is unavailable.");
        const theme = await readThemeFiles();
        let url: string;
        try {
          url = await prepareBundle(selected);
        } catch (error) {
          if (error instanceof RenderError) throw new CommandError(error.code, error.message);
          throw error;
        }
        return {
          video: videoMetadata(selected),
          url,
          scenes: selected.scenes.map(({ id, from, durationInFrames, wordTimings }) => ({
            id,
            from,
            duration: durationInFrames,
            wordTimings: wordTimings ? [...wordTimings] : undefined,
          })),
          ...(selected.beatGrids && { beatGrids: [...selected.beatGrids] }),
          ...(selected.warnings && { warnings: [...selected.warnings] }),
          audio: [
            ...(selected.narration ?? []).flatMap(({ sceneId, path, startFrame, durationInFrames }) =>
              path ? [{
                track: "narration" as const,
                label: sceneId ?? path,
                path,
                from: startFrame,
                duration: durationInFrames,
              }] : [],
            ),
            ...(selected.musicBeds ?? []).map((bed) => ({
              track: "music" as const,
              label: bed.file.split("/").at(-1) ?? bed.file,
              path: bed.file,
              from: bed.startFrame,
              duration: bed.endFrame - bed.startFrame,
              ducking: musicDuckingRanges(bed, selected.narration ?? []),
            })),
            ...(selected.soundEffects ?? []).map(({ path, cue, startFrame, durationInFrames }) => ({
              track: "sound-effects" as const,
              label: cue ?? path.split("/").at(-1) ?? path,
              path,
              from: startFrame,
              duration: durationInFrames,
            })),
          ],
          ...theme,
        };
      },
    ),
  };
}
