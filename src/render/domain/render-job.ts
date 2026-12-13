export type RenderJobId = `${string}:${number}`;

type RenderJob = Readonly<{ id: RenderJobId; target: string }>;

export type QueuedRenderJob = RenderJob & Readonly<{ state: "queued" }>;
export type RunningRenderJob = RenderJob & Readonly<{ state: "rendering" }>;
export type TerminalRenderJob = RenderJob & Readonly<
  { state: "complete"; path: string } | { state: "failed" | "canceled" }
>;

export type RenderAdmission =
  | { ok: true; id: RenderJobId }
  | { ok: false; reason: "duplicate-target" | "queue-full" | "queue-closed" };

export type RenderQueueSnapshot = Readonly<{
  pending: readonly QueuedRenderJob[];
  running: RunningRenderJob | null;
  recent: readonly TerminalRenderJob[];
}>;
