import { expect, it } from "vitest";
import { applyAgentEvent } from "./use-agent.js";

it("joins reply chunks within a turn and separates successive turns", () => {
  const session = "9f4159e0-c989-4deb-b2c2-089a82dd5cbc";
  let state = applyAgentEvent(undefined, { type: "started", session });
  state = applyAgentEvent(state, { type: "output", session, turn: 1, text: "First" });
  state = applyAgentEvent(state, { type: "output", session, turn: 1, text: " reply" });
  state = applyAgentEvent(state, { type: "output", session, turn: 2, text: "Second reply" });
  expect(state?.output).toBe("First reply\nSecond reply");
});
