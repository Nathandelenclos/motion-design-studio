import { ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { NodeDependencyInstaller } from "./node-dependency-installer.js";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: vi.fn(),
}));

describe("dependency installation", () => {
  it("passes the project path only as the subprocess working directory", async () => {
    const child = mockInstallProcess();
    const cwd = "/projects/O'Brian & friends";

    const installation = new NodeDependencyInstaller("npm/11.0.0").install(cwd);
    child.emit("close", 0);

    await expect(installation).resolves.toBeUndefined();
    const [executable, args, options] = vi.mocked(spawn).mock.calls.at(-1) ?? [];
    expect(options).toMatchObject({
      cwd,
      shell: false,
      stdio: ["ignore", "ignore", "pipe"],
    });
    if (process.platform === "win32") {
      expect(executable).toMatch(/cmd\.exe$/i);
      expect(args).toEqual(["/d", "/s", "/c", "npm.cmd install --ignore-scripts"]);
    } else {
      expect(executable).toBe("npm");
      expect(args).toEqual(["install", "--ignore-scripts"]);
    }
  });

  it.each([
    ["npm/11.29.1 node/v26.15.0", "npm", ["install", "--ignore-scripts"]],
    [
      "pnpm/11.29.1 npm/? node/v26.15.0",
      "pnpm",
      ["install", "--ignore-scripts", "--ignore-pnpmfile", "--ignore-workspace"],
    ],
    ["yarn/1.22.22", "yarn", ["install", "--ignore-scripts"]],
    ["yarn/4.0.0", "yarn", ["install"]],
    ["bun/1.0.0", "bun", ["install", "--ignore-scripts"]],
    ["other/1.0.0", "npm", ["install", "--ignore-scripts"]],
    ["pnpm; unwanted/11.0.0", "npm", ["install", "--ignore-scripts"]],
  ])("passes the expected install arguments for %s", async (userAgent, manager, args) => {
    const run = vi.fn(async (_manager: string, _args: string[], _directory: string) => undefined);
    const folder = "/projects/O'Brian & friends";

    await new NodeDependencyInstaller(userAgent, run).install(folder);

    expect(run).toHaveBeenCalledExactlyOnceWith(manager, args, folder);
  });

  it("disables scripts through the environment for Yarn Berry", async () => {
    const child = mockInstallProcess();

    const installation = new NodeDependencyInstaller("yarn/4.0.0").install("/demo");
    child.emit("close", 0);

    await installation;
    const env = vi.mocked(spawn).mock.lastCall?.[2]?.env;
    expect(env?.YARN_ENABLE_SCRIPTS).toBe("false");
    expect(env?.YARN_RC_FILENAME).toMatch(/^\.yarnrc-.+\.yml$/);
  });

  it("requires a manual Bun install when the project has a bunfig.toml", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mds-install-"));
    const run = vi.fn();
    try {
      await writeFile(join(directory, "bunfig.toml"), "");

      await expect(new NodeDependencyInstaller("bun/1.0.0", run).install(directory)).rejects.toThrow(
        "Project files were created. Dependencies were not installed because bunfig.toml can run code during install. Review it, then run bun install in the project directory.",
      );
      expect(run).not.toHaveBeenCalled();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("includes the package manager diagnostic when installation fails", async () => {
    const child = mockInstallProcess();
    const installation = new NodeDependencyInstaller("npm/11.0.0").install("/demo");

    child.stderr.end("Registry unavailable\n");
    child.emit("close", 1);

    await expect(installation).rejects.toThrow("Registry unavailable");
  });

  it("caps the amount of subprocess output included in an install failure", async () => {
    const child = mockInstallProcess();
    const installation = new NodeDependencyInstaller("npm/11.0.0").install("/demo");

    child.stderr.write("Registry unavailable\n".repeat(1024));
    child.stderr.end("Message after the limit\n");
    child.emit("close", 1);

    await expect(installation).rejects.toThrow("Registry unavailable");
    await expect(installation).rejects.not.toThrow("Message after the limit");
  });

  it.each(["NODE_AUTH_TOKEN", "REGISTRY_PAT"])("redacts %s from an install failure", async (name) => {
    const token = "fake-registry-token-for-install-test";
    vi.stubEnv(name, token);
    try {
      const child = mockInstallProcess();
      const installation = new NodeDependencyInstaller("npm/11.0.0").install("/demo");

      child.stderr.end(`Registry rejected token ${token}\n`);
      child.emit("close", 1);

      await expect(installation).rejects.toThrow("Registry rejected token [redacted]");
      await expect(installation).rejects.not.toThrow(token);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("returns an installation failure with a manual retry instruction", async () => {
    const run = vi.fn().mockRejectedValue(new Error("subprocess failed"));

    await expect(new NodeDependencyInstaller("pnpm/11.0.0", run).install("/demo")).rejects.toThrow(
      "Project files were created. Run pnpm install in the project directory.",
    );
  });
});

function mockInstallProcess() {
  const child = Object.assign(new ChildProcess(), {
    stderr: new PassThrough(),
  });
  vi.mocked(spawn).mockReturnValueOnce(child);
  return child;
}
