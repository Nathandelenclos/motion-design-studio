import { z } from "zod";
import { cueNamePattern, sceneIdPattern } from "../domain/script.js";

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
        cues: z.record(z.string().regex(cueNamePattern), z.int().nonnegative()).optional(),
      }),
    )
    .min(1),
});
