import { describe, expect, it } from "vitest";
import { bakeSize, createPhysicsBake, decodePhysicsBake, MAX_BAKE_BYTES } from "./physics-bake.js";

const fingerprint = "a".repeat(64);
const bakeKey = "b".repeat(64);

describe("physics bake", () => {
  it("replays the same transform after seeking and uses little-endian Float32", () => {
    const { bytes, setTransform } = createPhysicsBake(3, 1, fingerprint, bakeKey);
    setTransform(0, 0, [0, 0, 0], [0, 0, 0, 1]);
    setTransform(1, 0, [1.25, 2, 3], [0, 0, 0, 1]);
    setTransform(2, 0, [2, 3, 4], [0, 0, 0, 1]);
    expect([...bytes.slice(80 + 28, 80 + 32)]).toEqual([0, 0, 160, 63]);
    const replay = decodePhysicsBake(bytes, fingerprint);
    const frame = replay.transform(1, 0);
    expect(replay.transform(2, 0).position).toEqual([2, 3, 4]);
    expect(replay.transform(0, 0).position).toEqual([0, 0, 0]);
    expect(replay.transform(1, 0)).toEqual(frame);
    expect(frame).toEqual({ position: [1.25, 2, 3], rotation: [0, 0, 0, 1] });
    expect(() => replay.transform(1.5, 0)).toThrow("integer frame");
    expect(() => replay.transform(1, 1)).toThrow("body index");
  });

  it("rejects oversized dimensions before writing and oversized input before decoding", () => {
    const bodies = Math.floor((MAX_BAKE_BYTES - 80) / 28);
    expect(bakeSize(1, bodies)).toBeLessThanOrEqual(MAX_BAKE_BYTES);
    expect(() => createPhysicsBake(1, bodies + 1, fingerprint, bakeKey)).toThrow("16 MiB");
    expect(() => decodePhysicsBake(new Uint8Array(MAX_BAKE_BYTES + 1))).toThrow("16 MiB");
  });

  it("rejects stale bakes and malformed payload lengths", () => {
    const { bytes } = createPhysicsBake(1, 1, fingerprint, bakeKey);
    expect(decodePhysicsBake(bytes, fingerprint).bakeKey).toBe(bakeKey);
    expect(() => decodePhysicsBake(bytes, "c".repeat(64))).toThrow("stale");
    expect(() => decodePhysicsBake(bytes.subarray(0, bytes.length - 1))).toThrow("length");
  });
});
