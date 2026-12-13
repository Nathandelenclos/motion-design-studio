import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { startStudio } from "../studio/server/start.js";

export async function runStudio(
  args: string[],
  output: Pick<Console, "log" | "error">,
  project = process.cwd(),
  configuration?: string,
) {
  if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
    output.log("Usage: motion-design-studio studio");
    return 0;
  }
  if (args.length > 0) {
    output.error("Unsupported Studio arguments. Run motion-design-studio studio --help.");
    return 2;
  }
  try {
    const studio = await startStudio(project, configuration);
    const shutdown = () => {
      process.off("SIGTERM", shutdown);
      process.off("SIGINT", shutdown);
      void studio.close().catch(() => {
        process.exitCode = 1;
      });
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
    if (process.stdout.isTTY) {
      const start = await readFile(studio.startFile, "utf8");
      const url = /url=([^"]+)/.exec(start)?.[1];
      if (url) output.log(url);
    }
    const url = pathToFileURL(studio.startFile).href;
    const command =
      process.platform === "darwin"
        ? ["open", url]
        : process.platform === "win32"
          ? ["rundll32", "url.dll,FileProtocolHandler", url]
          : ["xdg-open", url];
    const browser = spawn(command[0], command.slice(1), { stdio: "ignore" });
    browser.on("error", () => output.error("Could not open the Studio browser."));
    browser.on("exit", (code) => {
      if (code !== 0) output.error("Could not open the Studio browser.");
    });
    browser.unref();
    return 0;
  } catch {
    output.error("Studio could not start. Run it from a motion-design-studio project.");
    return 1;
  }
}
