import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createReadDispatcher } from "./read-dispatcher.js";

const scope = { project: "/fixture", projectRoot: "/fixture", entryPoint: "mcp" } as const;
const live = new AbortController().signal;

function command() {
  return {
    name: "probe",
    description: "Read a fixture",
    inputSchema: z.looseObject({}),
    outputSchema: z.strictObject({ read: z.literal(true) }),
    effects: ["read"],
    mcpRead: true,
    run: vi.fn(async () => ({ read: true })),
  };
}

describe("read dispatcher", () => {
  it.each([
    { mcpRead: false },
    { cliOnly: true },
    { effects: ["read", "runs-code"] },
    { effects: ["write-project-files"] },
    { effects: ["paid-call"] },
  ])("excludes a command with incompatible metadata %j", async (metadata) => {
    const definition = { ...command(), ...metadata };
    const catalog = createReadDispatcher([definition], scope);
    expect(catalog.tools).toEqual([]);
    expect(await catalog.dispatch(definition.name, {}, live)).toMatchObject({
      error: { code: "unknown-command" },
    });
    expect(definition.run).not.toHaveBeenCalled();
  });

  it.each([{ maxCost: 1 }, { extra: "é".repeat(8192) }])(
    "rejects reserved or oversized inputs even if the command schema accepts them",
    async (input) => {
      const definition = command();
      const catalog = createReadDispatcher([definition], scope);
      expect(await catalog.dispatch(definition.name, input, live)).toMatchObject({
        error: { code: "invalid-input" },
      });
      expect(definition.run).not.toHaveBeenCalled();
    },
  );

  it("refuses a cancelled call before running the command", async () => {
    const definition = command();
    const catalog = createReadDispatcher([definition], scope);
    expect(await catalog.dispatch(definition.name, {}, AbortSignal.abort())).toMatchObject({
      error: { code: "cancelled" },
    });
    expect(definition.run).not.toHaveBeenCalled();
  });

  it("discards a result after the caller cancels", async () => {
    const abort = new AbortController();
    const definition = command();
    definition.run.mockImplementation(async () => {
      abort.abort();
      return { read: true };
    });
    const catalog = createReadDispatcher([definition], scope);
    expect(await catalog.dispatch(definition.name, {}, abort.signal)).toEqual({
      error: { code: "cancelled", message: "The command was cancelled." },
    });
  });

  it("hides filesystem details in an unexpected command failure", async () => {
    const definition = command();
    definition.run.mockRejectedValue(new Error("/outside/private.txt"));
    const catalog = createReadDispatcher([definition], scope);
    expect(await catalog.dispatch(definition.name, {}, live)).toEqual({
      error: { code: "internal", message: "Could not run the command." },
    });
  });

  it("refuses a result that fails output validation", async () => {
    const definition = command();
    definition.run.mockResolvedValue({ read: false });
    const catalog = createReadDispatcher([definition], scope);
    expect(await catalog.dispatch(definition.name, {}, live)).toMatchObject({
      error: { code: "internal" },
    });
  });

  it("refuses a non-object result even if the output schema accepts it", async () => {
    const definition = { ...command(), outputSchema: z.string(), run: async () => "payload" };
    const catalog = createReadDispatcher([definition], scope);
    expect(await catalog.dispatch(definition.name, {}, live)).toMatchObject({
      error: { code: "internal" },
    });
  });
});
