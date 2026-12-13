import { z } from "zod";
import { cueNamePattern } from "../../script/index.js";
import type { SoundEffectPlacement } from "../domain/sound-effect-placement.js";

const audioPath = z.string().regex(
  /^library\/sfx\/(?:[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. -]*\/)*[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. -]*\.(?:wav|mp3|ogg|m4a|aac|flac)(?![\s\S])/iu,
  "Use a local audio file under library/sfx/.",
);
const sceneId = z.string().regex(/^[a-z0-9-]+$/);
const frame = z.int().nonnegative();
const clip = { path: audioPath, durationInFrames: z.int().positive() };

export const soundEffectPlacementSchema = z.union([
  z.strictObject({ ...clip, frame, sceneId: sceneId.optional() }),
  z.strictObject({ ...clip, sceneId, cue: z.string().regex(cueNamePattern) }),
]) satisfies z.ZodType<SoundEffectPlacement>;
