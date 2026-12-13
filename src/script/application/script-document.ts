import { z } from "zod";

export const scriptSchema = z.strictObject({
  $schema: z.string(),
  scenes: z.array(
    z.strictObject({
      id: z.string().regex(/^[a-z0-9-]+$/),
      narration: z.string(),
      intent: z.string(),
      targetDurationSeconds: z.number().positive(),
      visualNotes: z.string(),
    }),
  ),
});
