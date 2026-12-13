import { z } from "zod";
import { SpendingError } from "../spending/index.js";
import { CommandError } from "./command.js";

type ProjectScope = Readonly<{ project: string; projectRoot: string; entryPoint: "mcp" }>;

type Command = {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  outputSchema: z.ZodType;
  effects: readonly string[];
  cliOnly?: boolean;
  mcpRead?: boolean;
  run(input: unknown, scope: ProjectScope): Promise<unknown>;
};

const errorMessages = {
  "budget-exceeded": "The project budget was exceeded.",
  "cancelled": "The command was cancelled.",
  "check-failed": "Project data did not pass validation.",
  "confirmation-required": "The command requires confirmation.",
  "conflict": "The project state changed.",
  "forbidden": "Access to the requested resource is forbidden.",
  "internal": "Could not run the command.",
  "invalid-input": "The arguments do not match the command schema.",
  "not-found": "The requested resource does not exist.",
  "unknown-command": "This command is unavailable.",
} as const;

type ErrorCode = keyof typeof errorMessages;
type DispatchResult =
  | { result: Record<string, unknown>; error?: never }
  | { result?: never; error: { code: ErrorCode; message: string } };

const failure = (code: ErrorCode) => ({
  error: { code, message: errorMessages[code] },
});

export function createReadDispatcher(
  definitions: readonly Command[],
  scope: ProjectScope,
  allowedNames?: readonly string[],
) {
  const allowed = new Map<string, Command>();
  const names = new Set(allowedNames);
  for (const command of definitions) {
    if (
      command.mcpRead !== true ||
      command.cliOnly ||
      command.effects.length !== 1 ||
      command.effects[0] !== "read" ||
      (allowedNames && !names.has(command.name))
    ) {
      continue;
    }
    if (allowed.has(command.name)) throw new Error("Duplicate catalog command.");
    allowed.set(command.name, command);
  }
  if (allowedNames && names.size !== allowed.size) {
    throw new Error("The MCP allowlist contains an unavailable command.");
  }

  const tools = Array.from(allowed.values(), (command) => ({
    name: command.name,
    description: command.description,
    inputSchema: { ...z.toJSONSchema(command.inputSchema, { io: "input" }), type: "object" as const },
    outputSchema: { ...z.toJSONSchema(command.outputSchema), type: "object" as const },
  }));
  return {
    tools,
    async dispatch(
      name: string,
      input: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<DispatchResult> {
      const command = allowed.get(name);
      if (!command) return failure("unknown-command");
      if (signal.aborted) return failure("cancelled");
      if (Object.hasOwn(input, "maxCost") || Buffer.byteLength(JSON.stringify(input)) > 16_384) {
        return failure("invalid-input");
      }

      const args = command.inputSchema.safeParse(input);
      if (!args.success) return failure("invalid-input");
      try {
        const result = await command.run(args.data, scope);
        if (signal.aborted) return failure("cancelled");
        const output = command.outputSchema.parse(result);
        if (typeof output !== "object" || output === null || Array.isArray(output)) {
          return failure("internal");
        }
        return { result: output as Record<string, unknown> };
      } catch (error) {
        const code = error instanceof CommandError || error instanceof SpendingError
          ? error.code
          : "internal";
        return failure(code);
      }
    },
  };
}
