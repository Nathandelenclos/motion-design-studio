import type { MusicBed, NarrationInterval } from "../../../mix/index.js";
import { musicLibraryPath, musicLibrarySchema } from "../../../music/index.js";
import { videoFileSchema } from "../../../project/index.js";
import {
  type CheckScriptUseCase,
  type Script,
  ScriptError,
  sceneDurationSeconds,
} from "../../../script/index.js";
import type { VideoFiles } from "../ports/video-files.js";

export type VideoComposition = Readonly<{
  id: string;
  title: string;
  format: Readonly<{ width: number; height: number }>;
  fps: number;
  codec: "h264";
  durationInFrames: number;
  musicBeds?: readonly MusicBed[];
  narration?: readonly NarrationInterval[];
}>;

type VideoCompositionError = Readonly<
  | {
      code:
        | "unreadable-videos-directory"
        | "unreadable-video-file"
        | "invalid-video-slug"
        | "invalid-video-json"
        | "invalid-video-script";
      path: string;
    }
  | {
      code: "invalid-video-file" | "invalid-music-library";
      path: string;
      fields: readonly Readonly<{ path: string; message: string }>[];
    }
>;

type PrepareVideoCompositionsInput = Readonly<{ projectDirectory: string }>;
type PrepareVideoCompositionsResult = Readonly<{
  videos: readonly VideoComposition[];
  errors: readonly VideoCompositionError[];
}>;

export class PrepareVideoCompositionsUseCase {
  constructor(
    private readonly videoFiles: VideoFiles,
    private readonly checkScript: Pick<CheckScriptUseCase, "execute">,
  ) {}

  async execute({
    projectDirectory,
  }: PrepareVideoCompositionsInput): Promise<PrepareVideoCompositionsResult> {
    const files = await this.videoFiles.list(projectDirectory);
    if (files === null) {
      return {
        videos: [],
        errors: [{ code: "unreadable-videos-directory", path: "videos" }],
      };
    }

    const videos: VideoComposition[] = [];
    const errors: VideoCompositionError[] = [];
    let library: Awaited<ReturnType<typeof loadMusicLibrary>> | undefined;
    for (const { slug, contents } of files) {
      const path = `videos/${slug}/video.json`;
      if (!/^[a-zA-Z0-9\u4e00-\u9fff-]+$/.test(slug)) {
        errors.push({ code: "invalid-video-slug", path });
        continue;
      }
      if (contents === null) {
        errors.push({ code: "unreadable-video-file", path });
        continue;
      }

      let data: unknown;
      try {
        data = JSON.parse(contents);
      } catch {
        errors.push({ code: "invalid-video-json", path });
        continue;
      }

      const parsed = videoFileSchema.safeParse(data);
      if (!parsed.success) {
        errors.push({
          code: "invalid-video-file",
          path,
          fields: parsed.error.issues.map((issue) => ({
            path: issue.path.map(String).join("."),
            message: issue.code === "unrecognized_keys" ? "Unexpected fields." : issue.message,
          })),
        });
        continue;
      }

      const { title, format, fps, render, musicBeds = [] } = parsed.data;
      const scriptPath = `videos/${slug}/script.json`;
      let script: Script;
      try {
        script = await this.checkScript.execute({
          projectRoot: projectDirectory,
          videoSlug: slug,
        });
      } catch (error) {
        if (!(error instanceof ScriptError)) throw error;
        errors.push({ code: "invalid-video-script", path: scriptPath });
        continue;
      }

      const durationInSeconds = script.scenes.reduce(
        (total, scene) => total + sceneDurationSeconds(scene),
        0,
      );
      const frameAt = (seconds: number) => Math.ceil(Number((seconds * fps).toFixed(6)));
      const durationInFrames = Math.max(1, frameAt(durationInSeconds));
      if (!Number.isSafeInteger(durationInFrames)) {
        errors.push({ code: "invalid-video-script", path: scriptPath });
        continue;
      }

      const beds: MusicBed[] = [];
      if (musicBeds.length > 0) {
        if (!library) {
          library = await loadMusicLibrary(this.videoFiles, projectDirectory);
          if (!library.success) {
            errors.push({
              code: "invalid-music-library",
              path: musicLibraryPath,
              fields: library.error.issues.map((issue) => ({
                path: issue.path.map(String).join("."),
                message: issue.message,
              })),
            });
          }
        }
        if (!library.success) continue;

        const { tracks } = library.data;
        const previousErrors = errors.length;
        for (const [index, bed] of musicBeds.entries()) {
          if (!Object.hasOwn(tracks, bed.trackId)) {
            errors.push({
              code: "invalid-video-file",
              path,
              fields: [
                {
                  path: `musicBeds.${index}.trackId`,
                  message: "Unknown music track.",
                },
              ],
            });
            continue;
          }
          const { file } = tracks[bed.trackId];
          if (!(await this.videoFiles.hasMusicFile(projectDirectory, file))) {
            errors.push({
              code: "invalid-music-library",
              path: musicLibraryPath,
              fields: [
                {
                  path: `tracks.${bed.trackId}.file`,
                  message: "Music file is missing or is not a regular file.",
                },
              ],
            });
            continue;
          }
          const startFrame = frameAt(bed.startSeconds);
          const endFrame = Math.min(durationInFrames, frameAt(bed.endSeconds));
          if (startFrame >= endFrame) continue;

          beds.push({
            file,
            startFrame,
            endFrame,
            fadeInFrames: bed.fadeInSeconds * fps,
            fadeOutFrames: bed.fadeOutSeconds * fps,
            volume: bed.volume,
          });
        }
        if (errors.length !== previousErrors) continue;
      }

      videos.push({
        id: slug,
        title,
        format,
        fps,
        codec: render.codec,
        durationInFrames,
        ...(beds.length > 0 && { musicBeds: beds }),
      });
    }
    return { videos, errors };
  }
}

async function loadMusicLibrary(files: VideoFiles, directory: string) {
  const contents = await files.readMusicLibrary(directory);
  let data: unknown;
  if (contents !== null) {
    try {
      data = JSON.parse(contents);
    } catch {
      // Invalid JSON receives the same project-file diagnostic as an unreadable library.
    }
  }
  return musicLibrarySchema.safeParse(data);
}
