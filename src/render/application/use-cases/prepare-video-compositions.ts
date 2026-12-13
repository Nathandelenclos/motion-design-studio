import { type LoudnessPreset, type MusicBed, type NarrationInterval, placeMusicBed } from "../../../mix/index.js";
import {
  type BeatGrid, type BeatTiming, type MusicTrack, musicFitIsCurrent, musicLibraryPath,
  musicLibrarySchema, trackBeatTiming,
} from "../../../music/index.js";
import {
  type Caption,
  captionsForScene,
  estimateWordTimings,
  hasNarration,
  type NarrationAudio,
  recordedWordTimings,
  type WordTiming,
} from "../../../narration/index.js";
import { videoFileSchema } from "../../../project/index.js";
import { placeSoundEffect, type SoundEffect } from "../../../sound-effects/index.js";
import {
  type CheckScriptUseCase,
  type Script,
  ScriptError,
  sceneDurationSeconds,
} from "../../../script/index.js";
import { endScene } from "../../domain/scene-timing.js";
import type { VideoFiles } from "../ports/video-files.js";

export const compositionIdPattern = /^[a-zA-Z0-9\u4e00-\u9fff-]+$/;

export type VideoComposition = Readonly<{
  id: string;
  title: string;
  format: Readonly<{ width: number; height: number }>;
  fps: number;
  codec: "h264" | "gif";
  loudnessPreset?: LoudnessPreset;
  durationInFrames: number;
  scenes: readonly Readonly<{
    id: string;
    from: number;
    durationInFrames: number;
    cues?: Readonly<Record<string, number>>;
    wordTimings?: readonly WordTiming[];
  }>[];
  captions?: readonly Caption[];
  burnSubtitles?: boolean;
  warnings?: readonly string[];
  musicBeds?: readonly MusicBed[];
  soundEffects?: readonly SoundEffect[];
  beatGrids?: readonly BeatGrid[];
  musicFitIssues?: readonly Readonly<{
    trackId: string; state: "stale" | "missing"; mode?: "loop" | "trim"; boundary?: "beat" | "bar";
  }>[];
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
      message?: string;
    }
  | {
      code: "invalid-video-file" | "invalid-music-library";
      path: string;
      fields: readonly Readonly<{ path: string; message: string }>[];
    }
>;

type PrepareVideoCompositionsInput = Readonly<{
  projectDirectory: string;
  videoSlug?: string;
  analyzeMusic?: boolean;
}>;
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
    ) => Pick<NarrationAudio, "path" | "durationSeconds" | "wordTimings" | "usedFallback" | "alignmentStale"> | undefined,
    private readonly analyzeTrack?: (projectRoot: string, track: MusicTrack) => Promise<BeatTiming | undefined>,
  ) {}

  async execute({
    projectDirectory,
    videoSlug,
    analyzeMusic,
  }: PrepareVideoCompositionsInput): Promise<PrepareVideoCompositionsResult> {
    const files = await this.videoFiles.list(projectDirectory, videoSlug);
    if (files === null) {
      return {
        videos: [],
        errors: [{ code: "unreadable-videos-directory", path: "videos" }],
      };
    }

    const videos: VideoComposition[] = [];
    const errors: VideoCompositionError[] = [];
    let library: Awaited<ReturnType<typeof loadMusicLibrary>> | undefined;
    const analyzedTracks = new Map<string, BeatTiming | undefined>();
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

      const { title, format, fps, render, musicBeds = [], soundEffects = [] } = parsed.data;
      const scriptPath = `videos/${slug}/script.json`;
      let script: Script;
      try {
        script = await this.checkScript.execute({
          projectRoot: projectDirectory,
          videoSlug: slug,
        });
      } catch (error) {
        if (!(error instanceof ScriptError)) throw error;
        errors.push({
          code: "invalid-video-script",
          path: scriptPath,
          ...(videoSlug !== undefined && { message: error.message }),
        });
        continue;
      }

      let end = { seconds: 0, frame: 0 };
      const narration: NonNullable<VideoComposition["narration"]>[number][] = [];
      const captions: Caption[] = [];
      const warnings: string[] = [];
      const scenes = script.scenes.map((scene) => {
        const from = end.frame;
        const narrated = hasNarration(scene.narration);
        const clip = narrated ? this.readNarration(slug, scene.id, scene.narration) : undefined;
        // The clip reader guarantees that every word ends within the audio duration.
        const seconds = sceneDurationSeconds(scene, clip?.durationSeconds);
        end = endScene(end, { seconds, narration: clip ? "clip" : narrated ? "script" : "silent" }, fps);
        const length = end.frame - from;
        if (clip && length > 0) {
          narration.push({ sceneId: scene.id, path: clip.path, startFrame: from, durationInFrames: length });
        }
        const interval = { id: scene.id, from, durationInFrames: length, ...(scene.cues && { cues: scene.cues }) };
        if (!narrated) return interval;
        let wordTimings = recordedWordTimings(clip?.wordTimings);
        if (!wordTimings) {
          wordTimings = estimateWordTimings(scene.narration, Math.min(seconds, length / fps));
          const reason = clip?.alignmentStale
            ? "has word timings for an earlier script"
            : clip?.usedFallback ? "has low-confidence narration alignment" : "has no narration word timestamps";
          warnings.push(`Scene "${scene.id}" ${reason}. Evenly spaced timings use ${clip ? "the clip duration" : "the script target"}.`);
        }
        captions.push(...captionsForScene(scene.narration, wordTimings, {
          startSeconds: from / fps,
          endSeconds: end.frame / fps,
        }));
        return { ...interval, wordTimings };
      });
      const durationInFrames = end.frame;
      if (!Number.isSafeInteger(durationInFrames)) {
        errors.push({ code: "invalid-video-script", path: scriptPath });
        continue;
      }

      const beds: MusicBed[] = [];
      const beatGrids: BeatGrid[] = [];
      const musicFitIssues: NonNullable<VideoComposition["musicFitIssues"]>[number][] = [];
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
          const track = tracks[bed.trackId];
          const { fit } = bed;
          if (fit && !musicFitIsCurrent(fit, { fps, durationInFrames })) {
            musicFitIssues.push({ trackId: bed.trackId, state: "stale", mode: fit.mode, boundary: fit.boundary });
            warnings.push(`Music fit for "${bed.trackId}" is stale. Run music-fit again.`);
            continue;
          }
          const file = fit?.file ?? track.file;
          if (!(await this.videoFiles.hasLocalAudioFile(projectDirectory, file))) {
            if (fit) {
              musicFitIssues.push({ trackId: bed.trackId, state: "missing", mode: fit.mode, boundary: fit.boundary });
              warnings.push(`Music fit for "${bed.trackId}" is missing. Run music-fit again.`);
              continue;
            }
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
          let timing = fit
            ? fit.bpm === undefined ? undefined : { bpm: fit.bpm, offsetSeconds: fit.firstBeatSeconds ?? 0 }
            : trackBeatTiming(track);
          if (fit && !timing) warnings.push(`No beat found for "${bed.trackId}". The fit uses plain trim and fade.`);
          if (!fit && !timing && analyzeMusic && this.analyzeTrack) {
            if (!analyzedTracks.has(bed.trackId)) {
              const estimate = await this.analyzeTrack(projectDirectory, track).catch(() => undefined);
              analyzedTracks.set(bed.trackId, estimate);
              if (!estimate) warnings.push(`No beat found for "${bed.trackId}". Set BPM in the music library.`);
            }
            timing = analyzedTracks.get(bed.trackId);
          }
          if (timing) {
            const firstFrame = placement.startFrame + timing.offsetSeconds * fps;
            const framesPerBeat = (fps * 60) / timing.bpm;
            if (Number.isFinite(framesPerBeat) && Math.round(firstFrame) < placement.endFrame) {
              beatGrids.push({ firstFrame, framesPerBeat, endFrame: placement.endFrame });
            }
          }
        }
        if (errors.length !== previousErrors) continue;
      }

      const effects: SoundEffect[] = [];
      const previousErrors = errors.length;
      for (const [index, placement] of soundEffects.entries()) {
        const effect = placeSoundEffect(placement, scenes, durationInFrames);
        const field = `soundEffects.${index}`;
        if (!effect) {
          errors.push({
            code: "invalid-video-file",
            path,
            fields: [{ path: `${field}.${"cue" in placement ? "cue" : "frame"}`, message: "Sound effect references an unknown cue or starts outside its scene or video." }],
          });
        } else if (!(await this.videoFiles.hasLocalAudioFile(projectDirectory, effect.path))) {
          errors.push({
            code: "invalid-video-file",
            path,
            fields: [{ path: `${field}.path`, message: "Sound effect must be a local regular file." }],
          });
        } else {
          effects.push(effect);
        }
      }
      if (errors.length !== previousErrors) continue;

      videos.push({
        id: slug,
        title,
        format,
        fps,
        codec: render.codec,
        ...(render.loudnessPreset && { loudnessPreset: render.loudnessPreset }),
        durationInFrames,
        scenes,
        ...(captions.length > 0 && { captions }),
        ...(warnings.length > 0 && { warnings }),
        ...(beds.length > 0 && { musicBeds: beds }),
        ...(effects.length > 0 && { soundEffects: effects }),
        ...(beatGrids.length > 0 && { beatGrids }),
        ...(musicFitIssues.length > 0 && { musicFitIssues }),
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
