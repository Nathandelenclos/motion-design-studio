import { z } from "zod";

export const musicLibraryPath = "library/music/library.json";

export const musicTrackId = z.string().regex(/^[a-z][a-z0-9-]*$/);
const nonBlank = z.string().regex(/\S/);
const seconds = z.number().nonnegative();
export const musicFilePath = z
  .string()
  .startsWith("library/music/")
  .refine(
    (path) =>
      /^library\/music\/(?:[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. -]*\/)*[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. -]*\.(?:wav|mp3|ogg|m4a|aac|flac)$/iu.test(path),
    { error: "Use a local audio file under library/music/." },
  );

export const musicLibrarySchema = z.strictObject({
  $schema: z.string().optional(),
  tracks: z.record(
    musicTrackId,
    z.strictObject({
      file: musicFilePath,
      source: nonBlank,
      license: nonBlank,
      attribution: nonBlank.optional(),
      bpm: z.number().positive().optional(),
      beatOffsetSeconds: seconds.optional(),
      beatsPerBar: z.int().positive().max(32).optional(),
      mood: nonBlank.optional(),
    }),
  ),
});

export const musicFitFilePattern = /^library\/music\/fit-[0-9a-f]{64}\.wav$/;

export const musicBedSchema = z
  .strictObject({
    trackId: musicTrackId,
    startSeconds: seconds,
    endSeconds: seconds,
    fadeInSeconds: seconds.default(0),
    fadeOutSeconds: seconds.default(0),
    volume: z.number().min(0).max(1).default(1),
    fit: z.strictObject({
      file: z.string().regex(musicFitFilePattern),
      durationInFrames: z.int().positive(),
      fps: z.int().positive(),
      bpm: z.number().positive().optional(),
      firstBeatSeconds: seconds.optional(),
      mode: z.enum(["trim", "loop"]).optional(),
      boundary: z.enum(["beat", "bar"]).optional(),
    }).optional(),
  })
  .refine(({ startSeconds, endSeconds }) => endSeconds > startSeconds, {
    path: ["endSeconds"],
    error: "End must be after start.",
  });

export type MusicTrack = z.infer<typeof musicLibrarySchema>["tracks"][string];
export type MusicBedDocument = z.infer<typeof musicBedSchema>;

export const beatGridSchema = z.strictObject({
  firstFrame: z.number().nonnegative(),
  framesPerBeat: z.number().positive(),
  endFrame: z.int().positive(),
});

export function musicFitIsCurrent(
  fit: NonNullable<MusicBedDocument["fit"]>,
  video: { durationInFrames: number; fps: number },
): boolean {
  return fit.durationInFrames === video.durationInFrames && fit.fps === video.fps;
}

export { type BeatGrid, snapToBeat } from "../domain/beat-grid.js";
