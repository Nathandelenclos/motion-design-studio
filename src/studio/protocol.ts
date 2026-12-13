import { z } from "zod";

const frame = z.int().nonnegative();
export const waveformBins = 128;
const audioPath = z.string().regex(
  /^(?:library\/music\/|videos\/[a-zA-Z0-9\u4e00-\u9fff-]+\/audio\/)(?:[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. -]*\/)*[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. -]*\.(?:wav|mp3|ogg|m4a|aac|flac)$/iu,
);
export const playbackRate = z.union([z.literal(-2), z.literal(-1), z.literal(1), z.literal(2)]);
export const studioMessage = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("load"),
    width: z.int().positive(),
    height: z.int().positive(),
    fps: z.int().positive(),
    durationInFrames: z.int().positive(),
    scenes: z.array(z.strictObject({ id: z.string(), from: frame, duration: frame })),
    audio: z.array(z.strictObject({ path: audioPath, duration: z.int().positive() })),
    tokens: z.unknown(),
    sounds: z.unknown(),
    frame,
  }),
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

export type StudioMessage = z.infer<typeof studioMessage>;
export type PreviewMessage = z.infer<typeof previewMessage>;
export type PlaybackRate = z.infer<typeof playbackRate>;
export type LoadPreview = Extract<StudioMessage, { type: "load" }>;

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
