import { z } from "zod";
import { maxProjectSlugLength, projectSlugPattern } from "../../shared/index.js";
import { CommandError } from "../../catalog/command.js";
import {
  type BakePhysicsUseCase,
  type ConfirmBake,
  PhysicsBakeError,
} from "../application/use-cases/bake-physics.js";

const slug = z
  .string()
  .max(maxProjectSlugLength)
  .regex(projectSlugPattern);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const inputSchema = z.strictObject({
  videoSlug: slug,
  simulation: slug.default("main"),
  expectedRevision: digest.optional(),
});
const outputSchema = z.strictObject({
  path: z.string(),
  revision: digest,
  fingerprint: digest,
  bakeKey: digest,
});

type ProjectScope = { projectRoot: string; confirm?: ConfirmBake };

function parse(input: unknown) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success)
    throw new CommandError("invalid-input", "Provide a video slug and valid bake options.");
  return parsed.data;
}

function commandError(error: unknown): never {
  if (error instanceof PhysicsBakeError) {
    const details =
      error.currentRevision === undefined ? undefined : { currentRevision: error.currentRevision };
    throw new CommandError(error.code, error.message, details);
  }
  const { code } = (error as { code?: string }) ?? {};
  if (code === "ENOENT")
    throw new CommandError(
      "not-found",
      "The physics simulation or a declared source file is missing.",
    );
  if (code === "ELOOP")
    throw new CommandError(
      "invalid-input",
      "Physics files must stay inside the video and cannot be symlinks.",
    );
  if (code === "EEXIST")
    throw new CommandError(
      "forbidden",
      "The physics bake appeared before writing. Run bake again.",
    );
  throw new CommandError(
    "check-failed",
    "Could not bake physics. Check the simulation module and physics directory.",
  );
}

export function bakeCommand(bake: BakePhysicsUseCase) {
  return {
    name: "bake" as const,
    description: "Bake 3D physics transforms for a video",
    inputSchema,
    outputSchema,
    effects: ["write-project-files", "runs-code"] as const,
    cli: {
      positional: "videoSlug",
      usage: "bake <video-slug> [--simulation <slug>] [--expected-revision <sha256>] [--json]",
      json: true,
      flags: {
        simulation: { type: "string", description: "Physics simulation slug (default: main)" },
        "expected-revision": { type: "string", description: "Expected physics bake revision" },
      } as const,
    },
    async prepare(input: unknown, { projectRoot }: ProjectScope) {
      const { videoSlug, simulation } = parse(input);
      try {
        return await bake.prepare({ projectRoot, videoSlug, simulation });
      } catch (error) {
        commandError(error);
      }
    },
    async run(input: unknown, { projectRoot, confirm }: ProjectScope) {
      const { videoSlug, simulation, expectedRevision } = parse(input);
      try {
        return outputSchema.parse(
          await bake.execute({ projectRoot, videoSlug, simulation, expectedRevision, confirm }),
        );
      } catch (error) {
        commandError(error);
      }
    },
  };
}
