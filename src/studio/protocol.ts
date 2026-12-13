import { z } from "zod";
import { beatGridSchema, musicFilePath } from "../music/index.js";
import { soundEffectFilePattern } from "../shared/index.js";

const frame = z.int().nonnegative();
export const waveformBins = 512;
const audioPath = z.union([
  musicFilePath,
  z.string().regex(soundEffectFilePattern),
  z.string().regex(/^videos\/[a-z0-9-]+\/audio\/narration-[a-z0-9-]+\.wav$/),
]);
export const playbackRate = z.union([z.literal(-2), z.literal(-1), z.literal(1), z.literal(2)]);
export const studioMessage = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("load"),
    width: z.int().positive(),
    height: z.int().positive(),
    fps: z.int().positive(),
    durationInFrames: z.int().positive(),
    scenes: z.array(z.strictObject({
      id: z.string(),
      from: frame,
      duration: frame,
      wordTimings: z.array(z.strictObject({
        word: z.string().min(1),
        startSeconds: z.number().nonnegative(),
        endSeconds: z.number().positive(),
      })).optional(),
    })),
    beatGrids: z.array(beatGridSchema).optional(),
    audio: z.array(z.strictObject({ path: audioPath, duration: z.int().positive() })),
    tokens: z.unknown(),
    sounds: z.unknown(),
    frame,
  }).refine(({ scenes, fps }) =>
    scenes.every(({ duration, wordTimings = [] }) =>
      wordTimings.every(({ startSeconds, endSeconds }, index) =>
        startSeconds >= (wordTimings[index - 1]?.endSeconds ?? 0) &&
        startSeconds < endSeconds &&
        endSeconds <= duration / fps,
      ),
    ),
    "Word timings must be ordered and fit their scene.",
  ),
  z.strictObject({ type: z.literal("seek"), frame }),
  z.strictObject({ type: z.literal("play") }),
  z.strictObject({ type: z.literal("pause") }),
  z.strictObject({ type: z.literal("rate"), rate: playbackRate }),
]);

export const previewMessage = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready") }),
  z.strictObject({ type: z.literal("loaded"), musicDucking: z.number().min(0).max(1) }),
  z.strictObject({ type: z.literal("frame"), frame }),
  z.strictObject({ type: z.literal("playing"), playing: z.boolean() }),
  z.strictObject({ type: z.literal("error") }),
  z.strictObject({
    type: z.literal("waveform"),
    clip: frame,
    peaks: z.array(z.number().min(0).max(1)).min(1).max(waveformBins).nullable(),
  }),
]);

export const voiceEvent = z.strictObject({
  invocationId: z.uuid(),
  phase: z.enum(["running", "succeeded", "failed", "cancelled", "uncertain"]),
});
export type VoiceEvent = z.infer<typeof voiceEvent>;

export type StudioMessage = z.infer<typeof studioMessage>;
export type PreviewMessage = z.infer<typeof previewMessage>;
export type PlaybackRate = z.infer<typeof playbackRate>;
export type LoadPreview = Extract<StudioMessage, { type: "load" }>;

export function loadPreviewMessage(
  { video, scenes, beatGrids, audio, tokens, sounds }: Pick<LoadPreview, "scenes" | "beatGrids" | "audio" | "tokens" | "sounds"> & {
    video: Pick<LoadPreview, "fps" | "durationInFrames"> & { format: Pick<LoadPreview, "width" | "height"> };
  },
  frame: number,
): LoadPreview {
  return {
    type: "load", ...video.format, fps: video.fps, durationInFrames: video.durationInFrames,
    scenes, ...(beatGrids && { beatGrids }), audio: audio.map(({ path, duration }) => ({ path, duration })), tokens, sounds, frame,
  };
}

export function receiveMessage<T>(
  event: Pick<MessageEvent, "origin" | "source" | "data">,
  source: Window | null,
  origin: string,
  schema: z.ZodType<T>,
): T | undefined {
  if (!source || event.source !== source || event.origin !== origin) return;
  const parsed = schema.safeParse(event.data);
  if (parsed.success) return parsed.data;
}
