import { spawn } from "node:child_process";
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
    if (manager !== "yarn") args.push("--ignore-scripts");
    if (manager === "pnpm") args.push("--ignore-pnpmfile");

    try {
      await this.run(manager, args, directory);
    } catch (error) {
      throw new Error(
        `Project files were created. Run ${manager} install in the project directory.`,
        {
          cause: error,
        },
      );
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
    npm_config_ignore_scripts: "true",
  };

  return new Promise((resolve, reject) => {
    const child = spawn(executable, parameters, {
      cwd,
      env,
      shell: false,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Package manager exited with status ${code}.`));
    });
  });
}
