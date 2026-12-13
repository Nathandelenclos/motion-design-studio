import { z } from "zod";

export const videoFileSchema = z.strictObject({
  $schema: z.string(),
  title: z.string().min(1),
  format: z.strictObject({
    width: z.int().positive().multipleOf(2).max(7680),
    height: z.int().positive().multipleOf(2).max(7680),
  }),
  fps: z.int().positive().max(240),
  render: z.strictObject({ codec: z.literal("h264") }),
});
