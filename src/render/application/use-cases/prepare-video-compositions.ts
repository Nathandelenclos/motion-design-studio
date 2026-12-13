import { type MusicBed, type NarrationInterval, placeMusicBed } from "../../../mix/index.js";
import { musicLibraryPath, musicLibrarySchema } from "../../../music/index.js";
import {
  type Caption,
  captionsForScene,
  estimateWordTimings,
  type NarrationClip,
  type WordTiming,
} from "../../../narration/index.js";
import { videoFileSchema } from "../../../project/index.js";
import {
  type CheckScriptUseCase,
  type Script,
  ScriptError,
  sceneDurationSeconds,
} from "../../../script/index.js";
import type { VideoFiles } from "../ports/video-files.js";

export const compositionIdPattern = /^[a-zA-Z0-9\u4e00-\u9fff-]+$/;

export type VideoComposition = Readonly<{
  id: string;
  title: string;
  format: Readonly<{ width: number; height: number }>;
  fps: number;
  codec: "h264" | "gif";
  durationInFrames: number;
  scenes: readonly Readonly<{
    id: string;
    from: number;
    durationInFrames: number;
    wordTimings?: readonly WordTiming[];
  }>[];
  captions?: readonly Caption[];
  burnSubtitles?: boolean;
  warnings?: readonly string[];
  musicBeds?: readonly MusicBed[];
  narration?: readonly (NarrationInterval & Readonly<{ sceneId?: string; path?: string }>)[];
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
    private readonly readNarration: (
      videoSlug: string,
      sceneId: string,
      narration: string,
    ) => Pick<NarrationClip, "path" | "durationSeconds" | "wordTimings"> | undefined,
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
      if (!compositionIdPattern.test(slug)) {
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

      let durationInSeconds = 0;
      let durationInFrames = 0;
      const narration: NonNullable<VideoComposition["narration"]>[number][] = [];
      const captions: Caption[] = [];
      const warnings: string[] = [];
      const scenes = script.scenes.map((scene) => {
        const from = durationInFrames;
        const hasNarration = scene.narration.trim().length > 0;
        const clip = hasNarration ? this.readNarration(slug, scene.id, scene.narration) : undefined;
        const timedEnd = clip?.wordTimings.at(-1)?.endSeconds;
        const seconds = sceneDurationSeconds(scene, timedEnd ?? clip?.durationSeconds);
        durationInSeconds += seconds;
        // A measured word must fit even when a previous scene rounded up to a frame.
        const requiredEnd = timedEnd === undefined ? from + Number(hasNarration) : from + Math.ceil(timedEnd * fps);
        const roundedEnd = Math.ceil(Number((durationInSeconds * fps).toFixed(6)));
        if (requiredEnd > roundedEnd) durationInSeconds = requiredEnd / fps;
        durationInFrames = Math.max(1, requiredEnd, roundedEnd);
        const length = durationInFrames - from;
        if (clip && length > 0) {
          narration.push({ sceneId: scene.id, path: clip.path, startFrame: from, durationInFrames: length });
        }
        if (!hasNarration) return { id: scene.id, from, durationInFrames: length };
        const wordTimings = timedEnd !== undefined && clip
          ? clip.wordTimings
          : estimateWordTimings(scene.narration, Math.min(seconds, length / fps));
        if (timedEnd === undefined) {
          warnings.push(`Scene "${scene.id}" has no narration word timestamps. Evenly spaced timings use ${clip ? "the clip duration" : "the script target"}.`);
        }
        captions.push(...captionsForScene(wordTimings, {
          startSeconds: from / fps,
          endSeconds: durationInFrames / fps,
        }));
        return { id: scene.id, from, durationInFrames: length, wordTimings };
      });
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
              fields: library.fields,
            });
          }
        }
        if (!library.success) continue;

        const { tracks } = library;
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
          const placement = placeMusicBed(file, bed, { fps, durationInFrames });
          if (!placement) {
            errors.push({
              code: "invalid-video-file",
              path,
              fields: [
                {
                  path: `musicBeds.${index}.startSeconds`,
                  message: "Music bed does not overlap a video frame.",
                },
              ],
            });
            continue;
          }
          beds.push(placement);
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
        scenes,
        ...(captions.length > 0 && { captions }),
        ...(warnings.length > 0 && { warnings }),
        ...(beds.length > 0 && { musicBeds: beds }),
        ...(narration.length > 0 && { narration }),
      });
    }
    return { videos, errors };
  }
}

async function loadMusicLibrary(files: VideoFiles, directory: string) {
  const contents = await files.readMusicLibrary(directory);
  if (contents === null) {
    return {
      success: false,
      fields: [{ path: "", message: "Cannot read the music library file." }],
    } as const;
  }

  let data: unknown;
  try {
    data = JSON.parse(contents);
  } catch {
    return { success: false, fields: [{ path: "", message: "Expected valid JSON." }] } as const;
  }

  const parsed = musicLibrarySchema.safeParse(data);
  if (parsed.success) return { success: true, tracks: parsed.data.tracks } as const;
  return {
    success: false,
    fields: parsed.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })),
  } as const;
}
