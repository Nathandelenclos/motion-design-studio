import { z } from "zod";
import { CommandError } from "../../catalog/command.js";
import {
  type BeatGrid, beatGridSchema, musicBedSchema, musicLibrarySchema, musicTrackId, snapToBeat,
} from "../application/music-library.js";
import type { FitMusicUseCase } from "../application/use-cases/fit-music.js";

export function musicCommands({ videoSlugSchema, fitMusic, prepareVideo, readLibrary }: {
  videoSlugSchema: z.ZodString;
  fitMusic: Pick<FitMusicUseCase, "execute">;
  prepareVideo(root: string, slug: string, analyzeMusic: boolean): Promise<{
    fps: number; durationInFrames: number; beatGrids?: readonly BeatGrid[]; warnings?: readonly string[];
  } | undefined>;
  readLibrary(root: string): Promise<string | null>;
}) {
  const gridInput = z.strictObject({
    videoSlug: videoSlugSchema,
    frame: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative()).optional(),
  });
  const fitInput = z.strictObject({
    videoSlug: videoSlugSchema,
    trackId: musicTrackId,
    mode: z.enum(["trim", "loop"]).default("loop"),
    boundary: z.enum(["beat", "bar"]).default("bar"),
  });

  async function video(root: string, slug: string, analyzeMusic: boolean) {
    const result = await prepareVideo(root, slug, analyzeMusic);
    if (!result) throw new CommandError("not-found", "Video is unavailable.");
    return result;
  }

  return {
    "beat-grid": {
      name: "beat-grid" as const,
      description: "Read a video's beat grid and snap a frame to the nearest beat",
      inputSchema: gridInput,
      outputSchema: z.strictObject({
        fps: z.int().positive(), grids: z.array(beatGridSchema), snappedFrame: z.int().nonnegative().optional(),
        warnings: z.array(z.string()).optional(),
      }),
      effects: ["runs-code"] as const,
      cliOnly: true,
      cli: {
        positional: "videoSlug", flags: { frame: { type: "string" as const } }, json: true,
        usage: "beat-grid <video> [--frame <frame>] [--json]",
      },
      async run(input: unknown, { projectRoot }: { projectRoot: string }) {
        const parsed = gridInput.safeParse(input);
        if (!parsed.success) throw new CommandError("invalid-input", "Provide a video and an optional non-negative frame.");
        const { fps, durationInFrames, beatGrids = [], warnings } = await video(projectRoot, parsed.data.videoSlug, true);
        const { frame } = parsed.data;
        if (frame !== undefined && frame >= durationInFrames) throw new CommandError("invalid-input", "Frame is outside the video.");
        return {
          fps, grids: [...beatGrids],
          ...(warnings && { warnings: [...warnings] }),
          ...(frame !== undefined && beatGrids.length > 0 && { snappedFrame: snapToBeat(frame, beatGrids) }),
        };
      },
    },
    "music-fit": {
      name: "music-fit" as const,
      description: "Generate a music bed fitted to a video's duration",
      inputSchema: fitInput,
      outputSchema: musicBedSchema,
      effects: ["runs-code", "write-project-files"] as const,
      cliOnly: true,
      cli: {
        positional: "videoSlug", json: true,
        flags: { track: { type: "string" as const }, mode: { type: "string" as const }, boundary: { type: "string" as const } },
        usage: "music-fit <video> --track <track> [--mode trim|loop] [--boundary beat|bar] [--json]",
      },
      async run(input: unknown, { projectRoot }: { projectRoot: string }) {
        const parsed = fitInput.safeParse(input);
        if (!parsed.success) throw new CommandError("invalid-input", "Provide a video, a track and valid fit options.");
        const { videoSlug, trackId, ...options } = parsed.data;
        const { fps, durationInFrames } = await video(projectRoot, videoSlug, false);
        const source = await readLibrary(projectRoot);
        let document: unknown;
        try {
          document = source && JSON.parse(source);
        } catch {
          throw new CommandError("check-failed", "The music library is invalid.");
        }
        const library = musicLibrarySchema.safeParse(document);
        if (!library.success) throw new CommandError("check-failed", "The music library is invalid.");
        if (!Object.hasOwn(library.data.tracks, trackId)) throw new CommandError("not-found", "Music track not found.");
        try {
          return musicBedSchema.parse(await fitMusic.execute({
            projectRoot, trackId, track: library.data.tracks[trackId], fps, durationInFrames, ...options,
          }));
        } catch (error) {
          throw new CommandError("check-failed", error instanceof RangeError ? error.message : "Could not decode or publish music.");
        }
      },
    },
  };
}
