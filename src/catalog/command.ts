import type { z } from "zod";

export type DispatchErrorCode = CommandError["code"] | "unknown-command";

export type StudioApproval = {
  approvedRevision?: string;
  expiresAt?: number;
  confirm?: (message: string, preview?: unknown) => Promise<boolean>;
  signal?: AbortSignal;
  started?: () => void;
};

export type McpProjectScope = Readonly<{ project: string; projectRoot: string; entryPoint: "mcp" }>;

export type McpReadCommand = {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType;
  effects: readonly string[];
  cliOnly?: boolean;
  mcpRead?: boolean;
  run(input: unknown, scope: McpProjectScope): Promise<unknown>;
};

export class CommandError extends Error {
  constructor(
    readonly code:
      | "invalid-input"
      | "not-found"
      | "forbidden"
      | "check-failed"
      | "internal"
      | "confirmation-required"
      | "budget-exceeded"
      | "conflict"
      | "provider-failed"
      | "provider-outcome-uncertain"
      | "cancelled"
      | "invalid-bake"
      | "missing-bake"
      | "oversized-bake"
      | "stale-bake",
    message: string,
    readonly details?: {
      currentRevision?: string | null;
      budget?: { estimate: number; remainingBudget: number | null };
    },
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function studioCommand<Input extends z.ZodType, Output extends z.ZodType>(
  description: string,
  effects: readonly ("read" | "runs-code")[],
  inputSchema: Input,
  outputSchema: Output,
  execute: (input: z.output<Input>) => Promise<z.input<Output>>,
) {
  return {
    description,
    effects,
    inputSchema,
    outputSchema,
    async run(value: unknown): Promise<z.output<Output>> {
      const input = inputSchema.safeParse(value);
      if (!input.success) throw new CommandError("invalid-input", "Invalid command input.");
      return outputSchema.parse(await execute(input.data));
    },
  };
}
