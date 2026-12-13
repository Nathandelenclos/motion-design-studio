import { expect, it } from "vitest";
import { cost } from "../../shared/domain/cost.js";
import { authorizeReservation, ceilingCoversEstimate, quoteBudget } from "./budget.js";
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
  expect(quoteBudget(cost(20), true, { budget: cost(160), ledger, claims }).remainingBudget).toBe(20);
  expect(quoteBudget(cost(0), true, { budget: cost(120), ledger, claims }).remainingBudget).toBe(0);
});

it.each([
  { budget: null, estimate: 0, needsPayment: false, allowed: true },
  { budget: null, estimate: 0, needsPayment: true, allowed: false },
  { budget: 120, estimate: 0, needsPayment: true, allowed: false },
  { budget: 140, estimate: 0, needsPayment: true, allowed: true },
  { budget: 160, estimate: 20, needsPayment: true, allowed: true },
  { budget: 160, estimate: 21, needsPayment: true, allowed: false },
])("quotes spending eligibility for $estimate micros with cap $budget and payment $needsPayment", ({
  budget, estimate, needsPayment, allowed,
}) => {
  const project = budget === null ? null : { budget: cost(budget), ledger, claims };
  expect(quoteBudget(cost(estimate), needsPayment, project).canExecute).toBe(allowed);
});

it.each([
  { estimate: 0, ceiling: undefined, allowed: false },
  { estimate: 0, ceiling: 0, allowed: true },
  { estimate: 10, ceiling: 9, allowed: false },
  { estimate: 10, ceiling: 10, allowed: true },
])("requires a ceiling of $ceiling to cover $estimate micros", ({ estimate, ceiling, allowed }) => {
  expect(ceilingCoversEstimate(cost(estimate), ceiling)).toBe(allowed);
});

it("rejects even a zero-cost provider call when existing costs exceed the budget", () => {
  const free = readPaidCall({ ...request, generationKey: "c".repeat(64), estimate: 0 });
  expect(() => authorizeReservation([free], ledger, claims, cost(120), {
    kind: "confirmed", maxCost: cost(0),
  }, false)).toThrow(expect.objectContaining({ code: "budget-exceeded", estimate: 0, remaining: 0 }));
});
