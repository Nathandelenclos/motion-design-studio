import { describe, expect, it, vi } from "vitest";
import { runHelp } from "./help.js";

describe("CLI help", () => {
  it.each([{ args: [] }, { args: ["--help"] }, { args: ["-h"] }])(
    "prints usage and succeeds with arguments $args",
    ({ args }) => {
      const output = { log: vi.fn(), error: vi.fn() };

      expect(runHelp(args, output)).toBe(0);
      expect(output.log).toHaveBeenCalledWith(
        expect.stringContaining("Usage: motion-design-studio [--help]"),
      );
      expect(output.error).not.toHaveBeenCalled();
    },
  );

  it.each([
    { args: ["--unknown"] },
    { args: ["init"] },
    { args: ["--help", "init"] },
    { args: ["--help=value"] },
    { args: ["--"] },
  ])("rejects unsupported arguments $args", ({ args }) => {
    const output = { log: vi.fn(), error: vi.fn() };

    expect(runHelp(args, output)).toBe(1);
    expect(output.error).toHaveBeenCalledWith(
      "Unsupported arguments. Run motion-design-studio --help.",
    );
    expect(output.log).not.toHaveBeenCalled();
  });
});
