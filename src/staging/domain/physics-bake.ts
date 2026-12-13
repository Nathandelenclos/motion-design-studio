export const MAX_BAKE_BYTES = 16 * 1024 * 1024;
const HEADER_BYTES = 80;
const TRANSFORM_BYTES = 7 * Float32Array.BYTES_PER_ELEMENT;
const MAGIC = 0x4d445342; // MDSB
const VERSION = 1;

export class PhysicsBakeError extends Error {
  constructor(
    readonly code:
      | "invalid-input"
      | "not-found"
      | "forbidden"
      | "conflict"
      | "confirmation-required"
      | "invalid-bake"
      | "missing-bake"
      | "oversized-bake"
      | "stale-bake"
      | "check-failed",
    message: string,
    readonly currentRevision?: string | null,
  ) {
    super(message);
  }
}

export type Position = readonly [number, number, number];
export type Rotation = readonly [number, number, number, number];

type Transform = Readonly<{ position: Position; rotation: Rotation }>;

export type PhysicsBake = Readonly<{
  fingerprint: string;
  bakeKey: string;
  frameCount: number;
  bodyCount: number;
  transform(frame: number, body: number): Transform;
}>;

function invalidBake(message: string): never {
  throw new PhysicsBakeError("invalid-bake", message);
}

function checkSize(bytes: number) {
  if (bytes > MAX_BAKE_BYTES) {
    throw new PhysicsBakeError("oversized-bake", "A physics bake cannot exceed 16 MiB.");
  }
}

export function bakeSize(frames: number, bodies: number): number {
  if (!Number.isSafeInteger(frames) || frames < 1 || !Number.isSafeInteger(bodies) || bodies < 1) {
    invalidBake("A physics bake requires positive frame and body counts.");
  }
  const size = HEADER_BYTES + frames * bodies * TRANSFORM_BYTES;
  checkSize(size);
  return size;
}

function transformOffset(frame: number, body: number, frames: number, bodies: number): number {
  if (!Number.isInteger(frame) || frame < 0 || frame >= frames) {
    invalidBake("Physics replay requires an integer frame inside the bake.");
  }
  if (!Number.isInteger(body) || body < 0 || body >= bodies) {
    invalidBake("Physics replay requires a body index inside the bake.");
  }
  return HEADER_BYTES + (frame * bodies + body) * TRANSFORM_BYTES;
}

function writeDigest(bytes: Uint8Array, offset: number, digest: string) {
  if (!/^[a-f0-9]{64}$/.test(digest)) invalidBake("Invalid physics bake digest.");
  for (let index = 0; index < 32; index++) {
    bytes[offset + index] = Number.parseInt(digest.slice(index * 2, index * 2 + 2), 16);
  }
}

function readDigest(bytes: Uint8Array, offset: number): string {
  return Array.from(bytes.subarray(offset, offset + 32), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function createPhysicsBake(
  frames: number,
  bodies: number,
  fingerprint: string,
  bakeKey: string,
) {
  const bytes = new Uint8Array(bakeSize(frames, bodies));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, MAGIC);
  view.setUint32(4, VERSION, true);
  view.setUint32(8, frames, true);
  view.setUint32(12, bodies, true);
  writeDigest(bytes, 16, fingerprint);
  writeDigest(bytes, 48, bakeKey);
  return {
    bytes,
    setTransform(frame: number, body: number, position: Position, rotation: Rotation) {
      let offset = transformOffset(frame, body, frames, bodies);
      for (const value of [...position, ...rotation]) {
        if (!Number.isFinite(Math.fround(value)))
          invalidBake("A physics transform must be finite.");
        view.setFloat32(offset, value, true);
        offset += 4;
      }
    },
  };
}

export function decodePhysicsBake(bytes: Uint8Array, expectedFingerprint?: string): PhysicsBake {
  checkSize(bytes.byteLength);
  if (bytes.byteLength < HEADER_BYTES) invalidBake("Invalid physics bake header length.");
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (header.getUint32(0) !== MAGIC || header.getUint32(4, true) !== VERSION) {
    invalidBake("Unknown physics bake format or version.");
  }
  const frameCount = header.getUint32(8, true);
  const bodyCount = header.getUint32(12, true);
  if (bakeSize(frameCount, bodyCount) !== bytes.byteLength)
    invalidBake("Invalid physics bake payload length.");
  const fingerprint = readDigest(bytes, 16);
  if (expectedFingerprint !== undefined && expectedFingerprint !== fingerprint) {
    throw new PhysicsBakeError("stale-bake", "The physics bake is stale. Run bake again.");
  }
  const bakeKey = readDigest(bytes, 48);
  const view = new DataView(new Uint8Array(bytes).buffer);
  for (let offset = HEADER_BYTES; offset < view.byteLength; offset += 4) {
    if (!Number.isFinite(view.getFloat32(offset, true)))
      invalidBake("A physics transform must be finite.");
  }
  return {
    fingerprint,
    bakeKey,
    frameCount,
    bodyCount,
    transform(frame, body) {
      const at = transformOffset(frame, body, frameCount, bodyCount);
      return {
        position: [
          view.getFloat32(at, true),
          view.getFloat32(at + 4, true),
          view.getFloat32(at + 8, true),
        ],
        rotation: [
          view.getFloat32(at + 12, true),
          view.getFloat32(at + 16, true),
          view.getFloat32(at + 20, true),
          view.getFloat32(at + 24, true),
        ],
      };
    },
  };
}

export function validatePhysicsReplay(
  bytes: Uint8Array | null,
  path: string,
  source: Readonly<{ fingerprint: string; frameCount: number; fps: number }>,
  video: Readonly<{ fps: number; durationInFrames: number }>,
): asserts bytes is Uint8Array {
  if (bytes === null)
    throw new PhysicsBakeError("missing-bake", `Missing ${path}. Run bake first.`);
  const replay = decodePhysicsBake(bytes, source.fingerprint);
  if (replay.frameCount !== source.frameCount)
    invalidBake("The physics bake frame count does not match the simulation.");
  if (source.fps !== video.fps)
    throw new PhysicsBakeError(
      "stale-bake",
      `The physics bake uses ${source.fps} fps and the video uses ${video.fps} fps. Update the simulation fps and run bake again.`,
    );
  if (replay.frameCount !== video.durationInFrames)
    throw new PhysicsBakeError(
      "stale-bake",
      `The physics bake frame count (${replay.frameCount}) must match the video frame count (${video.durationInFrames}). Update the simulation frame count and run bake again.`,
    );
}
