import { z } from "zod";
import { CommandError, studioCommand } from "../../catalog/command.js";
import type { RunAgentUseCase } from "../application/use-cases/run-agent-use-case.js";
import { AgentSessionError } from "../application/use-cases/run-agent-use-case.js";

const controller = { controller: z.uuid() };
const session = { ...controller, session: z.uuid() };
const text = z.string().trim().min(1).max(2000);
const done = z.strictObject({});

export type AgentApproval = {
  approvedRevision?: string;
  confirm?: (message: string, preview?: unknown) => Promise<boolean>;
};

async function execute<T>(operation: () => T | Promise<T>) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof AgentSessionError) throw new CommandError("conflict", error.message);
    throw error;
  }
}

export function agentCommands(agent: RunAgentUseCase) {
  const start = z.strictObject({
    ...controller, videoSlug: z.string().max(255).regex(/^[a-zA-Z0-9\u4e00-\u9fff-]+$/), request: text,
  });
  return {
    "agent-start": {
      description: "Preview and confirm launching the configured agent",
      effects: ["runs-code"] as const,
      requiresApproval: true as const,
      inputSchema: start,
      async run(value: unknown, approval?: AgentApproval) {
        const input = start.safeParse(value);
        if (!input.success) throw new CommandError("invalid-input", "Invalid agent request.");
        const approved = approval?.approvedRevision;
        if (approved) return execute(() => agent.start(input.data, approved));
        const { revision, details } = await execute(() => agent.preview(input.data));
        const message = "The agent runs with your OS permissions. It can access files outside the project, send data to its provider, and incur charges outside Studio.";
        await approval?.confirm?.(message, details);
        throw new CommandError("confirmation-required", message, { currentRevision: revision });
      },
    },
    "agent-message": studioCommand(
      "Send a message to the running agent", ["runs-code"],
      z.strictObject({ ...session, text }), done,
      async (input) => {
        await execute(() => agent.message(input.controller, input.session, input.text));
        return {};
      },
    ),
    "agent-permission": studioCommand(
      "Answer a pending agent permission", ["runs-code"],
      z.strictObject({ ...session, permission: z.uuid(), allow: z.boolean() }), done,
      async (input) => {
        await execute(() => agent.answer(input.controller, input.session, input.permission, input.allow));
        return {};
      },
    ),
    "agent-stop": studioCommand(
      "Stop the agent session", ["runs-code"], z.strictObject(session), done,
      async (input) => {
        await execute(() => agent.stop(input.controller, input.session));
        return {};
      },
    ),
  };
}
