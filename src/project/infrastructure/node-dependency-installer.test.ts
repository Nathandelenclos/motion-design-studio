import { ChildProcess, spawn } from "node:child_process";
import process from "node:process";
import { describe, expect, it, vi } from "vitest";
import { NodeDependencyInstaller } from "./node-dependency-installer.js";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: vi.fn(),
}));

describe("dependency installation", () => {
  it("passes the project path only as the subprocess working directory", async () => {
    const child = new ChildProcess();
    vi.mocked(spawn).mockReturnValueOnce(child);
    const cwd = "/projects/O'Brian & friends";

    const installation = new NodeDependencyInstaller("npm/11.0.0").install(cwd);
    child.emit("close", 0);

    await expect(installation).resolves.toBeUndefined();
    const [executable, args, options] = vi.mocked(spawn).mock.calls[0];
    expect(options).toMatchObject({ cwd, shell: false, stdio: "ignore" });
    if (process.platform === "win32") {
      expect(executable).toMatch(/cmd\.exe$/i);
      expect(args).toEqual(["/d", "/s", "/c", "npm.cmd install --ignore-scripts"]);
    } else {
      expect(executable).toBe("npm");
      expect(args).toEqual(["install", "--ignore-scripts"]);
    }
  });

  it.each([
    ["npm/11.29.1 node/v26.15.0", "npm"],
    ["pnpm/11.29.1 npm/? node/v26.15.0", "pnpm"],
    ["yarn/4.0.0", "yarn"],
    ["bun/1.0.0", "bun"],
    ["other/1.0.0", "npm"],
    ["pnpm; unwanted/11.0.0", "npm"],
  ])("selects an allowed package manager for %s", async (userAgent, manager) => {
    const run = vi.fn(async (_manager: string, _args: string[], _directory: string) => undefined);
    const folder = "/projects/O'Brian & friends";

    await new NodeDependencyInstaller(userAgent, run).install(folder);

    expect(run).toHaveBeenCalledExactlyOnceWith(manager, expect.any(Array), folder);
    expect(run.mock.calls[0]?.[1]).toContain("install");
  });

  it("returns an installation failure with a manual retry instruction", async () => {
    const run = vi.fn().mockRejectedValue(new Error("subprocess failed"));

    await expect(new NodeDependencyInstaller("pnpm/11.0.0", run).install("/demo")).rejects.toThrow(
      "Project files were created. Run pnpm install in the project directory.",
    );
  });
});
