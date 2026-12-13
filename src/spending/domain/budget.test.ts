import { expect, it } from "vitest";
import { cost } from "../../shared/domain/cost.js";
import { authorizeReservation, remainingBudget } from "./budget.js";
import { readClaim, readLedgerEntry, readPaidCall } from "./paid-call.js";

const request = readPaidCall({
  generationKey: "a".repeat(64), provider: "openai", command: "voice",
  port: "speech-synthesizer", entryPoint: "studio", estimate: 100,
});
const recorded = {
  ...request, time: "2026-12-13T10:00:00.000Z",
  callId: "944fceec-5ac3-4f20-a4c6-f24c686316c5",
};
const ledger = [readLedgerEntry({ ...recorded, outcome: "succeeded", actualCost: 40, usage: { characters: 40 } })];
const owner = { host: "fixture", pid: 1, runId: "944fceec-5ac3-4f20-a4c6-f24c686316c6" };
const claims = [
  readClaim({ ...recorded, owner, status: "started" }),
  readClaim({
    ...recorded, owner, status: "uncertain", generationKey: "b".repeat(64),
    callId: "944fceec-5ac3-4f20-a4c6-f24c686316c7",
  }),
];

it("subtracts actual costs and open claims once and floors the available budget at zero", () => {
  expect(remainingBudget(cost(160), ledger, claims)).toBe(20);
  expect(remainingBudget(cost(120), ledger, claims)).toBe(0);
});

it("rejects even a zero-cost provider call when existing costs exceed the budget", () => {
  const free = readPaidCall({ ...request, generationKey: "c".repeat(64), estimate: 0 });
  expect(() => authorizeReservation([free], ledger, claims, cost(120), {
    kind: "confirmed", maxCost: cost(0),
  }, false)).toThrow(expect.objectContaining({ code: "budget-exceeded", estimate: 0, remaining: 0 }));
});
