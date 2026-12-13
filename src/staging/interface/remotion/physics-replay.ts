import { useCurrentFrame } from "remotion";
import type { PhysicsBake } from "../../application/physics-replay.js";

export { decodePhysicsBake, type PhysicsBake } from "../../application/physics-replay.js";

export function useBakedTransform(bake: PhysicsBake, body: number) {
  return bake.transform(useCurrentFrame(), body);
}
