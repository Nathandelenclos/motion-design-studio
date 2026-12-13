import { z } from "zod";
import { cueNamePattern } from "../../script/index.js";
import { soundEffectFilePattern } from "../../shared/index.js";
import type { SoundEffectPlacement } from "../domain/sound-effect-placement.js";

const sceneId = z.string().regex(/^[a-z0-9-]+$/);
const frame = z.int().nonnegative();
const clip = {
  path: z.string().regex(soundEffectFilePattern, "Use a local audio file under library/sfx/."),
  durationInFrames: z.int().positive(),
};

export const soundEffectPlacementSchema = z.union([
  z.strictObject({ ...clip, frame, sceneId: sceneId.optional() }),
  z.strictObject({ ...clip, sceneId, cue: z.string().regex(cueNamePattern) }),
]) satisfies z.ZodType<SoundEffectPlacement>;
