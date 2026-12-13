import { expect, it } from "vitest";
import { isBilledGeneration, readLedgerEntry, readPaidCall } from "./paid-call.js";

const request = readPaidCall({
  generationKey: "a".repeat(64), provider: "elevenlabs", command: "sfx-generate",
  port: "sound-effect-generator", entryPoint: "cli", estimate: 100,
});
const recorded = {
  ...request, time: "2026-12-13T10:00:00.000Z",
  callId: "944fceec-5ac3-4f20-a4c6-f24c686316c5",
};

it.each([
  [{ outcome: "succeeded", actualCost: 110, usage: { credits: 1 } }, true],
  [{ outcome: "refused-request", actualCost: 0 }, false],
  [{ outcome: "uncertain" }, false],
] as const)("classifies a recorded generation correctly for %j", (outcome, billed) => {
  expect(isBilledGeneration(readLedgerEntry({ ...recorded, ...outcome }), request.generationKey)).toBe(billed);
});
