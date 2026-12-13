export { decodePhysicsBake, type PhysicsBake } from "../domain/physics-bake.js";

export type BakedPhysicsAsset = Readonly<{
  simulation: string;
  path: string;
  fingerprint: string;
}>;
