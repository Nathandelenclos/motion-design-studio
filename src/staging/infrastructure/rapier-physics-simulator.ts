import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { PhysicsSimulator, SimulationSource } from "../application/ports/physics-bakes.js";
import { createPhysicsBake, PhysicsBakeError } from "../domain/physics-bake.js";

const coordinate = z.number().min(-1e6).max(1e6);
const distance = coordinate.positive();
const vector = z.tuple([coordinate, coordinate, coordinate]);
const quaternion = z
  .tuple([coordinate, coordinate, coordinate, coordinate])
  .refine(
    (value) => Math.abs(value.reduce((sum, component) => sum + component ** 2, 0) - 1) < 1e-5,
  );
const worldSchema = z.strictObject({
  gravity: vector,
  bodies: z
    .array(
      z.strictObject({
        type: z.enum(["fixed", "dynamic"]),
        position: vector,
        rotation: quaternion.optional(),
        collider: z.discriminatedUnion("type", [
          z.strictObject({
            type: z.literal("box"),
            halfExtents: z.tuple([distance, distance, distance]),
          }),
          z.strictObject({ type: z.literal("sphere"), radius: distance }),
        ]),
      }),
    )
    .min(1),
});

function seededRandom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

async function loadSimulation(source: SimulationSource) {
  // Use fresh copies of the fingerprinted bytes so Node cannot reuse modules from a prior bake.
  const directory = await mkdtemp(join(tmpdir(), "mds-physics-"));
  try {
    for (const [name, bytes] of source.modules) {
      const path = join(directory, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes, { flag: "wx" });
    }
    const { default: createWorld } = await import(
      pathToFileURL(join(directory, source.entry)).href
    );
    if (typeof createWorld !== "function") {
      throw new PhysicsBakeError(
        "invalid-input",
        "The physics module must default-export a function.",
      );
    }
    const parsed = worldSchema.safeParse(
      await createWorld({ inputs: source.inputs, random: seededRandom(source.seed) }),
    );
    if (!parsed.success)
      throw new PhysicsBakeError(
        "invalid-input",
        "The physics module returned invalid gravity, bodies or colliders.",
      );
    return parsed.data;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const loadRapier = async () => {
  const { default: rapier } = await import("@dimforge/rapier3d-deterministic-compat");
  await rapier.init();
  return rapier;
};

export class RapierPhysicsSimulator implements PhysicsSimulator {
  private engine?: ReturnType<typeof loadRapier>;

  async bake(source: SimulationSource) {
    const config = await loadSimulation(source);
    this.engine ??= loadRapier();
    const rapier = await this.engine;
    const bakeKey = createHash("sha256")
      .update(
        JSON.stringify([
          source.fingerprint,
          "@dimforge/rapier3d-deterministic-compat",
          rapier.version(),
        ]),
      )
      .digest("hex");
    const { bytes, setTransform } = createPhysicsBake(
      source.frameCount,
      config.bodies.length,
      source.fingerprint,
      bakeKey,
    );
    const [x, y, z] = config.gravity;
    const world = new rapier.World({ x, y, z });
    try {
      world.timestep = 1 / (source.fps * source.stepsPerFrame);
      const bodies = config.bodies.map(({ type, position, rotation, collider }) => {
        const descriptor =
          type === "dynamic" ? rapier.RigidBodyDesc.dynamic() : rapier.RigidBodyDesc.fixed();
        descriptor.setTranslation(...position);
        if (rotation)
          descriptor.setRotation({
            x: rotation[0],
            y: rotation[1],
            z: rotation[2],
            w: rotation[3],
          });
        const body = world.createRigidBody(descriptor);
        world.createCollider(
          collider.type === "box"
            ? rapier.ColliderDesc.cuboid(...collider.halfExtents)
            : rapier.ColliderDesc.ball(collider.radius),
          body,
        );
        return body;
      });
      for (let frame = 0; frame < source.frameCount; frame++) {
        if (frame > 0) {
          for (let step = 0; step < source.stepsPerFrame; step++) world.step();
        }
        bodies.forEach((body, index) => {
          const { x, y, z } = body.translation();
          const rotation = body.rotation();
          setTransform(frame, index, [x, y, z], [rotation.x, rotation.y, rotation.z, rotation.w]);
        });
      }
      return { bytes, bakeKey };
    } finally {
      world.free();
    }
  }
}
