import { z } from "zod";
import { sceneIdPattern } from "../domain/script.js";

export const scriptSchema = z.strictObject({
  $schema: z.string(),
  scenes: z
    .array(
      z.strictObject({
        id: z.string().regex(sceneIdPattern),
        narration: z.string(),
        intent: z.string(),
        targetDurationSeconds: z.number().positive(),
        visualNotes: z.string(),
      }),
    )
    .min(1),
});
