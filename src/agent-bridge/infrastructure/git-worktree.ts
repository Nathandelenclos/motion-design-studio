import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Worktree } from "../application/agent-session.js";

const execute = promisify(execFile);

export async function readGitWorktree(project: string): Promise<Worktree | undefined> {
  const run = async (args: string[]) => (await execute("/usr/bin/git", [
    "--no-pager", "--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false",
    "-c", "core.quotePath=true", "-c", "color.ui=false", ...args,
  ], {
    cwd: project,
    env: { PATH: "/usr/bin:/bin", LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" },
    maxBuffer: 128 * 1024,
    timeout: 3000,
  })).stdout;

  try {
    // A project-configured clean filter can run even when textconv is disabled.
    const filters = await run(["config", "--name-only", "--list"]);
    const overrides = [...new Set(filters.split("\n"))]
      .filter((name) => /^filter\.[^\r\n]+\.(clean|process|required)$/.test(name))
      .flatMap((name) => ["-c", `${name}=${name.endsWith(".required") ? "false" : ""}`]);
    const prefix = (await run(["rev-parse", "--show-prefix"])).trimEnd();
    const status = (await run([...overrides, "status", "--porcelain=v1", "--no-renames", "-z", "--untracked-files=all", "--ignore-submodules=all", "--", "."]))
      .split("\0").filter(Boolean).map((entry) => entry.slice(0, 3) + entry.slice(3 + prefix.length));
    const diff = [
      "diff", "--relative", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", "--ignore-submodules=all",
      "--src-prefix=a/", "--dst-prefix=b/", "--line-prefix=",
      "--output-indicator-new=+", "--output-indicator-old=-", "--output-indicator-context= ",
    ];
    const staged = await run([...overrides, ...diff, "--cached", "--", "."]);
    const unstaged = await run([...overrides, ...diff, "--", "."]);
    return { status, staged, unstaged };
  } catch {
    return undefined;
  }
}
