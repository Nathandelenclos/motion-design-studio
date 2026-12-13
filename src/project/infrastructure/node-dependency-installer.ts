import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import type { DependencyInstaller } from "../application/ports/dependency-installer.js";

type PackageManager = "npm" | "pnpm" | "yarn" | "bun";
type RunInstall = (manager: PackageManager, options: string[], directory: string) => Promise<void>;

export class NodeDependencyInstaller implements DependencyInstaller {
  constructor(
    private readonly userAgent: string | undefined,
    private readonly run: RunInstall = runInstall,
  ) {}

  async install(directory: string): Promise<void> {
    const agent = this.userAgent?.split("/")[0];
    const manager = agent === "pnpm" || agent === "yarn" || agent === "bun" ? agent : "npm";
    const args = ["install"];
    if (manager !== "yarn" || this.userAgent?.startsWith("yarn/1.")) args.push("--ignore-scripts");
    if (manager === "pnpm") args.push("--ignore-pnpmfile", "--ignore-workspace");

    if (manager === "bun" && existsSync(join(directory, "bunfig.toml"))) {
      throw new Error(
        "Project files were created. Dependencies were not installed because bunfig.toml can run code during install. Review it, then run bun install in the project directory.",
      );
    }

    try {
      await this.run(manager, args, directory);
    } catch (error) {
      const retry = `Project files were created. Run ${manager} install in the project directory.`;
      throw new Error(error instanceof Error ? `${retry}\n${error.message}` : retry, {
        cause: error,
      });
    }
  }
}

function runInstall(manager: PackageManager, args: string[], cwd: string): Promise<void> {
  const needsWindowsShim = process.platform === "win32" && manager !== "bun";
  const executable = needsWindowsShim
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe")
    : manager;
  // Windows package managers use .cmd shims. Only fixed executable names and options reach cmd.exe.
  const parameters = needsWindowsShim
    ? ["/d", "/s", "/c", `${manager}.cmd ${args.join(" ")}`]
    : args;
  const env = {
    ...process.env,
    NoDefaultCurrentDirectoryInExePath: "1",
    YARN_ENABLE_SCRIPTS: "false",
    YARN_IGNORE_PATH: "1",
    // Yarn Berry searches the project and its parents for this name, skipping their plugin config.
    YARN_RC_FILENAME: `.yarnrc-${randomUUID()}.yml`,
    npm_config_ignore_scripts: "true",
  };

  return new Promise((resolve, reject) => {
    const child = spawn(executable, parameters, {
      cwd,
      env,
      shell: false,
      stdio: ["ignore", "ignore", "pipe"],
    });
    const outputLimit = 4096;
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk.slice(0, outputLimit + 1 - stderr.length);
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }

      // Drop the cutoff line so a partial credential cannot escape redaction.
      if (stderr.length > outputLimit)
        stderr = stderr.slice(0, stderr.lastIndexOf("\n", outputLimit) + 1);
      const secrets = Object.entries(env)
        .filter(([name]) =>
          /token|secret|password|credential|(?:api|private|access)[_-]?key|auth|(?:^|_)pat$/i.test(name),
        )
        .map(([, value]) => value)
        .filter((value): value is string => Boolean(value))
        .sort((a, b) => b.length - a.length);
      for (const secret of secrets) stderr = stderr.replaceAll(secret, "[redacted]");
      const detail = stderr
        .replace(/(https?:\/\/)[^/\s@]+@/g, "$1[redacted]@")
        .trim()
        .slice(0, outputLimit);
      const reason = signal ? `signal ${signal}` : `status ${code}`;
      reject(new Error(`Package manager exited with ${reason}.${detail ? `\n${detail}` : ""}`));
    });
  });
}
