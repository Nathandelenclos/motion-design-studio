import { z } from "zod";

export const musicLibraryPath = "library/music/library.json";

const trackId = z.string().regex(/^[a-z][a-z0-9-]*$/);
const nonBlank = z.string().regex(/\S/);
const seconds = z.number().nonnegative();

export const musicLibrarySchema = z.strictObject({
  $schema: z.string().optional(),
  tracks: z.record(
    trackId,
    z.strictObject({
      file: z
        .string()
        .startsWith("library/music/")
        .refine(
          (path) =>
            /^library\/music\/(?:[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. -]*\/)*[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. -]*\.(?:wav|mp3|ogg|m4a|aac|flac)$/iu.test(
              path,
            ),
          { error: "Use a local audio file under library/music/." },
        ),
      source: nonBlank,
      license: nonBlank,
      attribution: nonBlank.optional(),
      bpm: z.number().positive().optional(),
      mood: nonBlank.optional(),
    }),
  ),
});

export const musicBedSchema = z
  .strictObject({
    trackId,
    startSeconds: seconds,
    endSeconds: seconds,
    fadeInSeconds: seconds.default(0),
    fadeOutSeconds: seconds.default(0),
    volume: z.number().min(0).max(1).default(1),
  })
  .refine(({ startSeconds, endSeconds }) => endSeconds > startSeconds, {
    path: ["endSeconds"],
    error: "End must be after start.",
  });
