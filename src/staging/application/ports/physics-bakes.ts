export type BakeTarget = Readonly<{ projectRoot: string; videoSlug: string; simulation: string }>;
export type BakeVideoTiming = Readonly<{ id: string; fps: number; durationInFrames: number }>;

export type SimulationSource = Readonly<{
  entry: string;
  modules: ReadonlyMap<string, Uint8Array>;
  inputs: unknown;
  seed: number;
  fps: number;
  stepsPerFrame: number;
  frameCount: number;
  fingerprint: string;
}>;

export type PreparedBake = Readonly<{
  path: string;
  revision: string | null;
  source: SimulationSource;
}>;

export interface PhysicsBakes {
  prepare(target: BakeTarget): Promise<PreparedBake>;
  save(target: BakeTarget, prepared: PreparedBake, bytes: Uint8Array): Promise<string>;
}

export interface PhysicsSimulator {
  bake(source: SimulationSource): Promise<{ bytes: Uint8Array; bakeKey: string }>;
}
