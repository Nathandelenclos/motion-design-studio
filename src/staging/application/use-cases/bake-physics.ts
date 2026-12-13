import { PhysicsBakeError } from "../../domain/physics-bake.js";
import type { BakeTarget, PhysicsBakes, PhysicsSimulator } from "../ports/physics-bakes.js";

export { PhysicsBakeError };

export type ConfirmBake = (path: string, revision: string) => Promise<boolean>;
type BakePhysicsCommand = BakeTarget &
  Readonly<{
    expectedRevision?: string;
    confirm?: ConfirmBake;
  }>;

export class BakePhysicsUseCase {
  constructor(
    private readonly bakes: PhysicsBakes,
    private readonly simulator: PhysicsSimulator,
  ) {}

  async prepare(target: BakeTarget) {
    const { path, revision, source } = await this.bakes.prepare(target);
    return { path, revision, fingerprint: source.fingerprint };
  }

  async execute({ expectedRevision, confirm, ...target }: BakePhysicsCommand) {
    const prepared = await this.bakes.prepare(target);
    if (expectedRevision !== undefined && expectedRevision !== prepared.revision) {
      throw new PhysicsBakeError(
        "conflict",
        "The physics bake revision changed. Read the current revision and retry.",
        prepared.revision,
      );
    }
    if (
      prepared.revision &&
      expectedRevision === undefined &&
      !(await confirm?.(prepared.path, prepared.revision))
    ) {
      throw new PhysicsBakeError(
        "confirmation-required",
        `Overwriting ${prepared.path} requires confirmation or --expected-revision.`,
        prepared.revision,
      );
    }
    const { bytes, bakeKey } = await this.simulator.bake(prepared.source);
    const revision = await this.bakes.save(target, prepared, bytes);
    return { path: prepared.path, revision, fingerprint: prepared.source.fingerprint, bakeKey };
  }
}
