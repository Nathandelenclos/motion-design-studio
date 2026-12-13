import { z } from "zod";

export const videoFileSchema = z.strictObject({
  $schema: z.string(),
  title: z.string().min(1),
  format: z.strictObject({
    width: z.int().positive(),
    height: z.int().positive(),
  }),
  fps: z.int().positive(),
  render: z.strictObject({ codec: z.literal("h264") }),
});
