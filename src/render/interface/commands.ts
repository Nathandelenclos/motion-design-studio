import { z } from "zod";
import { CommandError, studioCommand } from "../../catalog/command.js";
import { RenderError, type ReportRenderProgress } from "../application/ports/video-renderer.js";
import type { PreviewVideo } from "../application/ports/preview-bundler.js";
import {
  compositionIdPattern,
  type PrepareVideoCompositionsUseCase,
  type VideoComposition,
} from "../application/use-cases/prepare-video-compositions.js";
import type { RenderVideoUseCase } from "../application/use-cases/render-video.js";

const inputSchema = z.strictObject({
  videoSlug: z.string().max(255).regex(compositionIdPattern),
});
const outputSchema = z.strictObject({
  path: z.string(),
  durationSeconds: z.number().positive(),
});

export function renderCommand(renderVideo: RenderVideoUseCase) {
  return {
    name: "render" as const,
    description: "Render a video to MP4 or GIF",
    inputSchema,
    outputSchema,
    effects: ["runs-code", "write-project-files"] as const,
    cli: {
      positional: "videoSlug",
      usage: "render <video> [--json]",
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
      const parsed = inputSchema.safeParse(input);
      if (!parsed.success) {
        throw new CommandError(
          "invalid-input",
          "Provide a video slug such as example or launch-demo.",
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
});
const audioClip = z.strictObject({
  track: z.enum(["narration", "music"]),
  label: z.string(),
  path: z.string(),
  from: z.int().nonnegative(),
  duration: z.int().positive(),
});
const manifest = z.object({ name: z.string().regex(/\S/) });

export function studioVideoCommands({
  prepare,
  readManifest,
  readThemeFiles,
  prepareBundle,
}: {
  prepare(): ReturnType<PrepareVideoCompositionsUseCase["execute"]>;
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
        audio: z.array(audioClip),
        tokens: z.unknown(),
        sounds: z.unknown(),
      }),
      async ({ video: id }) => {
        const project = await prepare();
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
          scenes: selected.scenes.map(({ id, from, durationInFrames }) => ({
            id,
            from,
            duration: durationInFrames,
          })),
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
            ...(selected.musicBeds ?? []).map(({ file, startFrame, endFrame }) => ({
              track: "music" as const,
              label: file.split("/").at(-1) ?? file,
              path: file,
              from: startFrame,
              duration: endFrame - startFrame,
            })),
          ],
          ...theme,
        };
      },
    ),
  };
}
