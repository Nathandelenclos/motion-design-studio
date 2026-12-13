import { z } from "zod";

export const studioRenderQueueLimits = { queued: 8, recent: 16 } as const;
export const studioRenderJobId = z.templateLiteral([z.uuidv4(), ":", z.int()])
  .check(z.regex(/:[1-9]\d{0,15}$/))
  .refine((id) => Number.isSafeInteger(Number(id.slice(37))));

const outputPath = z.string().regex(/^videos\/([a-zA-Z0-9\u4e00-\u9fff-]{1,255})\/out\/\1\.(?:mp4|gif)$/);
const job = z.object({ id: studioRenderJobId, target: outputPath });
const phase = z.enum(["preparation", "bundling", "browser-download", "rendering", "encoding", "publication"]);
const count = z.int().nonnegative();

export const studioRenderQueueSchema = z.object({
  schemaVersion: z.literal(1),
  revision: count,
  available: z.boolean(),
  queued: z.array(job.extend({ state: z.literal("queued") })).max(studioRenderQueueLimits.queued),
  rendering: job.extend({
    state: z.enum(["rendering", "cancel-requested"]),
    progress: z.object({
      phase, renderedFrames: count.optional(), totalFrames: count.optional(),
      percentage: z.number().min(0).max(100).optional(),
    }),
    publication: z.object({ status: z.literal("cleanup-uncertain"), output: outputPath.nullable() }).optional(),
  }).nullable(),
  recent: z.array(z.discriminatedUnion("state", [
    job.extend({ state: z.literal("canceled") }),
    job.extend({ state: z.literal("complete"), path: outputPath }),
    job.extend({
      state: z.literal("failed"), phase, frame: count.optional(),
      code: z.enum(["render-failed", "publication-failed"]),
      message: z.enum(["The render failed.", "The render could not be published."]),
    }),
  ])).max(studioRenderQueueLimits.recent),
});
