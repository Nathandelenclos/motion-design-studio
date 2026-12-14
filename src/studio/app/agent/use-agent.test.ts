import { expect, it } from "vitest";
import { agentEvent, type AgentEvent } from "../../../agent-bridge/index.js";
import { applyAgentEvent } from "./use-agent.js";

const session = "9f4159e0-c989-4deb-b2c2-089a82dd5cbc";
const foreign = "0f4159e0-c989-4deb-b2c2-089a82dd5cbc";
const id = "cd207ae4-2a11-48d3-898c-b6bf734c788c";
const permission = { type: "permission", session, id, request: {
  title: "Edit scene", effect: "edit", target: "tracked.txt", canAllow: true,
} } as const;
const step = { type: "tool-step", session, turn: 1, id: 1, title: "Edit scene", kind: "edit", status: "pending" } as const;
const finished: Extract<AgentEvent, { type: "finished" }> = { type: "finished", session, reason: "Stopped", cleanupUncertain: false, review: {
  priorEdits: false, uncertain: false, staged: null, unstaged: null, untracked: [],
} };

function play(...events: AgentEvent[]) {
  return events.reduce<ReturnType<typeof applyAgentEvent>>((state, value, at) => {
    const event = agentEvent.parse(value);
    return event.type === "ready" ? state : applyAgentEvent(state, event, at);
  }, applyAgentEvent(undefined, { type: "started", session }, 0));
}

it("keeps accepted messages, grouped replies and updated tool steps in arrival order", () => {
  const state = play(
    { type: "message", session, turn: 1, text: "First request" },
    { type: "output", session, turn: 1, text: "First" },
    step,
    { type: "output", session, turn: 1, text: " reply" },
    { ...step, status: "completed" },
    { type: "output", session, turn: 2, text: "Second reply" },
  );
  expect(state?.entries.map(({ event }) => event)).toEqual([
    expect.objectContaining({ type: "message", text: "First request" }),
    expect.objectContaining({ type: "output", text: "First reply" }),
    expect.objectContaining({ type: "tool-step", status: "completed" }),
    expect.objectContaining({ type: "output", text: "Second reply" }),
  ]);
});

it.each(["approved", "denied", "expired"] as const)("keeps one %s permission without reopening it", (outcome) => {
  const state = play(permission, permission, { type: "permission-ended", session: foreign, id, outcome: "denied" },
    { type: "permission-ended", session, id, outcome }, permission);
  expect(state?.entries).toEqual([{ at: 0, event: permission, outcome }]);
});

it("expires unanswered permissions at finish and ignores foreign or late entries", () => {
  const state = play(permission, { ...step, session: foreign }, finished, step);
  expect(state?.entries).toEqual([{ at: 0, event: permission, outcome: "expired" }, { at: 2, event: finished }]);
});

it("rejects paid approval events and invalid diff paths at the stream boundary", () => {
  expect(agentEvent.safeParse({ type: "paid-approval", session, approval: "fake" }).success).toBe(false);
  for (const path of ["../outside", "/absolute", "a//b"]) {
    expect(agentEvent.safeParse({ ...finished, review: { ...finished.review, untracked: [path] } }).success).toBe(false);
  }
});
