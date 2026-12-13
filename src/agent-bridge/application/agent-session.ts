export type FrameComment = { id: string; startFrame: number; endFrame: number; text: string };

export type Permission = {
  title: string;
  effect: string;
  target: string;
  canAllow: boolean;
};

export type Worktree = { status: string[]; staged: string; unstaged: string };
export type AgentReview = {
  priorEdits: boolean;
  uncertain: boolean;
  staged: string | null;
  unstaged: string | null;
  untracked: string[];
};

export type AgentEvent =
  | { type: "ready"; controller: string }
  | { type: "started" | "idle" | "working"; session: string }
  | { type: "output"; session: string; text: string }
  | { type: "permission"; session: string; id: string; request: Permission }
  | { type: "permission-ended"; session: string; id: string }
  | { type: "finished"; session: string; reason: string; cleanupUncertain: boolean; review: AgentReview };

export type AgentConnection = {
  prompt(request: string, comments?: FrameComment[]): Promise<void>;
  close(): Promise<boolean>;
};

export type AgentLaunch = {
  name: "Claude Code" | "Codex";
  revision: string;
  redact(value: string): string;
  connect(options: {
    output(value: string): void;
    permission(request: Permission): Promise<boolean>;
    permissionDenied(): void;
    terminated(reason: string): void;
  }, signal: AbortSignal): Promise<AgentConnection>;
};

export function reviewChanges(before: Worktree | undefined, after: Worktree | undefined): AgentReview {
  const priorEdits = Boolean(before?.status.length);
  const staged = after && after.staged !== before?.staged ? after.staged : null;
  const unstaged = after && after.unstaged !== before?.unstaged ? after.unstaged : null;
  const untracked = after?.status
    .filter((entry) => entry.startsWith("?? ") && !before?.status.includes(entry))
    .map((entry) => entry.slice(3)) ?? [];
  return {
    priorEdits,
    uncertain: !before || !after || priorEdits,
    staged,
    unstaged,
    untracked,
  };
}
