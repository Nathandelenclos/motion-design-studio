import { constants, watch } from "node:fs";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type {
  StudioCommandTrace,
  StudioProjectChange,
  StudioProjectFiles,
} from "../application/ports/studio-project-files.js";

export class NodeStudioProjectFiles implements StudioProjectFiles {
  constructor(private readonly root: string) {}

  async read(path: "motion.json" | "theme/tokens.json" | "theme/sounds.json") {
    const root = await realpath(this.root);
    const source = await realpath(resolve(root, path));
    const suffix = relative(root, source);
    if (isAbsolute(suffix) || suffix === ".." || suffix.startsWith(`..${sep}`)) {
      throw new Error("Project file is outside the project.");
    }
    const file = await open(source, "r");
    try {
      const stats = await file.stat();
      const limit = 1024 * 1024;
      if (!stats.isFile() || stats.size > limit) throw new Error("Invalid project file size.");
      const bytes = Buffer.alloc(limit + 1);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead > limit) throw new Error("Invalid project file size.");
      return JSON.parse(bytes.toString("utf8", 0, bytesRead).replace(/^\uFEFF/, "")) as unknown;
    } finally {
      await file.close();
    }
  }

  async record(trace: StudioCommandTrace) {
    const root = resolve(this.root, ".mds");
    await mkdir(root, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await lstat(root)).isDirectory()) throw new Error("Invalid Studio trace directory.");
    const file = await open(
      resolve(root, "studio-commands.jsonl"),
      constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await file.writeFile(
        `${JSON.stringify({ time: new Date().toISOString(), entryPoint: "studio", ...trace })}\n`,
      );
    } finally {
      await file.close();
    }
  }

  watch(onChange: (change: StudioProjectChange) => void, signal: AbortSignal) {
    const watcher = watch(this.root, { recursive: true, signal }, (_event, file) => {
      const path = file?.split(sep).join("/");
      if (!path) return onChange("scene");
      if (/^\.mds\/word-alignments\/[a-f0-9]{64}\.json$/.test(path)) return onChange("data");
      if (path.split("/").some((part) => part.startsWith(".") || part === "node_modules")) return;
      if (/^videos\/[^/]+\/comments\.json$/.test(path)) return onChange("comments");
      if (
        /^(motion\.json|theme\/(tokens|sounds)\.json|videos\/[^/]+\/(video|script)\.json)$/.test(
          path,
        )
      ) {
        return onChange("data");
      }
      if (/^videos\/[^/]+\/out(\/|$)/.test(path)) return;
      if (/^videos\/[^/]+\/physics(\/|$)/.test(path)) {
        if (!path.endsWith(".lock")) onChange("scene");
        return;
      }
      if (/^(assets|library|videos\/[^/]+\/audio)(\/|$)/.test(path)) return onChange("data");
      onChange("scene");
    });
    watcher.on("error", () => {
      if (!signal.aborted) onChange("scene");
    });
  }
}
