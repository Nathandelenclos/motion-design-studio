import { describe, expect, it, vi } from "vitest";
import { runCli } from "./run.js";

describe("MCP launch command", () => {
  it("advertises the MCP launcher and its startup options", async () => {
    const output = { log: vi.fn(), error: vi.fn() };
    expect(await runCli(["--help"], output)).toBe(0);
    expect(output.log).toHaveBeenLastCalledWith(expect.stringContaining("  mcp  "));
    expect(await runCli(["mcp", "--help"], output)).toBe(0);
    expect(output.log).toHaveBeenLastCalledWith(expect.stringContaining("--allowlist <file>"));
    expect(output.error).not.toHaveBeenCalled();
  });

  it.each([["--project"], ["--project", "one", "--project", "two"], ["--port", "4000"]])(
    "rejects invalid launch arguments without echoing them",
    async (...args) => {
      const output = { log: vi.fn(), error: vi.fn() };
      expect(await runCli(["mcp", ...args], output)).toBe(2);
      expect(output.log).not.toHaveBeenCalled();
      expect(output.error).toHaveBeenCalledWith(
        "Usage: motion-design-studio mcp [--project <dir>] [--allowlist <file>]",
      );
    },
  );
});
