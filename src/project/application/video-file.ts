import { z } from "zod";
import { loudnessPresets } from "../../mix/index.js";
import { musicBedSchema } from "../../music/index.js";
import { soundEffectPlacementSchema } from "../../sound-effects/index.js";

export const videoFileSchema = z.strictObject({
  $schema: z.string(),
  title: z.string().min(1),
  format: z.strictObject({
    width: z.int().positive().multipleOf(2).max(7680),
    height: z.int().positive().multipleOf(2).max(7680),
  }),
  fps: z.int().positive().max(240),
  render: z.strictObject({
    codec: z.enum(["h264", "gif"]),
    loudnessPreset: z.enum(loudnessPresets).optional(),
  }),
  musicBeds: z.array(musicBedSchema).optional(),
  soundEffects: z.array(soundEffectPlacementSchema).optional(),
});
