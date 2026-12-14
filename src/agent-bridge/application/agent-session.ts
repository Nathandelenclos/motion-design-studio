import { z } from "zod";

export type FrameComment = { id: string; startFrame: number; endFrame: number; text: string };

export const toolEffect = z.enum(["read", "edit", "delete", "move", "search", "execute", "fetch"]);
export const toolStatus = z.enum(["pending", "in_progress", "completed", "failed"]);
const permissionOutcome = z.enum(["approved", "denied", "expired"]);
const displayText = z.string().max(1024 * 1024);
const permission = z.strictObject({
  title: z.string().min(1).max(4096), effect: toolEffect, target: z.string().min(1).max(2048), canAllow: z.boolean(),
});

export const projectPath = z.string().min(1).max(4096).refine((path) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Reject unsafe path characters.
  !/[\\:"\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffd]/u.test(path) &&
  path.split("/").every((part) => part.trim() === part && part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git") &&
  !path.startsWith("~"));

const fileDiff = z.strictObject({
  path: projectPath,
  additions: z.int().nonnegative(),
  removals: z.int().nonnegative(),
  lines: z.array(displayText).nullable(),
});
const diff = z.strictObject({ files: z.array(fileDiff), omitted: z.boolean() });
const review = z.strictObject({
  priorEdits: z.boolean(), uncertain: z.boolean(),
  staged: diff.nullable(), unstaged: diff.nullable(), untracked: z.array(projectPath),
});
const session = { session: z.uuid() };
const turn = { ...session, turn: z.int().positive() };
const step = z.object({ id: z.int().positive(), kind: toolEffect, status: toolStatus, title: z.string().min(1).max(4096) });

export const agentEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready"), controller: z.uuid() }),
  z.strictObject({ type: z.literal("started"), ...session }),
  z.strictObject({ type: z.enum(["working", "idle"]), ...session }),
  z.strictObject({ type: z.literal("message"), ...turn, text: displayText }),
  z.strictObject({ type: z.literal("output"), ...turn, text: displayText }),
  z.strictObject({ type: z.literal("tool-step"), ...turn, ...step.shape }),
  z.strictObject({ type: z.literal("permission"), ...session, id: z.uuid(), request: permission }),
  z.strictObject({ type: z.literal("permission-ended"), ...session, id: z.uuid(), outcome: permissionOutcome }),
  z.strictObject({ type: z.literal("finished"), ...session, reason: z.string(), cleanupUncertain: z.boolean(), review }),
]);

export type Permission = z.infer<typeof permission>;
export type PermissionOutcome = z.infer<typeof permissionOutcome>;
export type AgentEvent = z.infer<typeof agentEvent>;
export type Worktree = { status: string[]; staged: string; unstaged: string };

export type AgentConnection = {
  prompt(request: string, comments?: FrameComment[]): Promise<void>;
  close(): Promise<boolean>;
};

export type AgentLaunch = {
  name: "Claude Code" | "Codex";
  revision: string;
  redact(value: string): string;
  display(value: string): string;
  connect(options: {
    output(value: string): void;
    step(summary: z.infer<typeof step>): void;
    permission(request: Permission): { decision: Promise<boolean>; deny(): void } | undefined;
    permissionDenied(): void;
    terminated(reason: string): void;
  }, signal: AbortSignal): Promise<AgentConnection>;
};

function projectDiff(patch: string, redact: AgentLaunch["redact"], display: AgentLaunch["display"]) {
  const files: z.infer<typeof fileDiff>[] = [];
  let omitted = false;
  for (const section of patch ? patch.split(/(?=^diff --git )/mu) : []) {
    const [header, ...rows] = section.replace(/\n$/u, "").split("\n");
    const path = /^diff --git a\/(.+) b\/\1$/u.exec(header)?.[1];
    if (!path || !projectPath.safeParse(path).success || display(path) !== path) {
      omitted = true;
      continue;
    }
    const start = rows.findIndex((line) => line.startsWith("@@ "));
    const hunk = start < 0 ? [] : rows.slice(start);
    const oldPath = rows[start - 2]?.slice(4).replace(/\t$/u, "");
    const newPath = rows[start - 1]?.slice(4).replace(/\t$/u, "");
    const supported = rows[start - 2]?.startsWith("--- ") && rows[start - 1]?.startsWith("+++ ") &&
      (oldPath === `a/${path}` || oldPath === "/dev/null") &&
      (newPath === `b/${path}` || newPath === "/dev/null");
    const edits = hunk.filter((line) => /^[ +-]/u.test(line));
    const crossesLines = ["+", "-"].some((exclude) => {
      const text = edits.filter((line) => !line.startsWith(exclude)).map((line) => line.slice(1));
      return text.length > 0 && redact(`${text.join("\n")}\n`) !== `${text.map(redact).join("\n")}\n`;
    });
    const lines = supported && !crossesLines ? hunk.flatMap((line) => {
      if (/^[ +-]/u.test(line)) return [line[0] + display(line.slice(1))];
      const range = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/u.exec(line)?.[0];
      return range ? [range] : [];
    }) : null;
    files.push({
      path, lines,
      additions: supported ? edits.filter((line) => line.startsWith("+")).length : 0,
      removals: supported ? edits.filter((line) => line.startsWith("-")).length : 0,
    });
  }
  return { files, omitted: omitted || (patch.length > 0 && files.length === 0) };
}

export function reviewChanges(
  before: Worktree | undefined, after: Worktree | undefined, { redact, display }: Pick<AgentLaunch, "redact" | "display">,
): z.infer<typeof review> {
  const priorEdits = Boolean(before?.status.length);
  const staged = after && after.staged !== before?.staged ? projectDiff(after.staged, redact, display) : null;
  const unstaged = after && after.unstaged !== before?.unstaged ? projectDiff(after.unstaged, redact, display) : null;
  const untracked = after?.status
    .filter((entry) => entry.startsWith("?? ") && !before?.status.includes(entry))
    .map((entry) => entry.slice(3)) ?? [];
  const paths = untracked.filter((path) => projectPath.safeParse(path).success && display(path) === path);
  return { priorEdits, uncertain: !before || !after || priorEdits || paths.length !== untracked.length, staged, unstaged, untracked: paths };
}
