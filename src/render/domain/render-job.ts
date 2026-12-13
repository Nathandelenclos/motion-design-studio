export type RenderJobId = `${string}:${number}`;

export type RenderJob = Readonly<{ id: RenderJobId; target: string }>;

export type QueuedRenderJob = RenderJob & Readonly<{ state: "queued" }>;
export type RenderJobPhase = "preparation" | "bundling" | "browser-download" | "rendering" | "encoding" | "publication";
export type RenderJobProgress = Readonly<{
  phase: RenderJobPhase;
  renderedFrames?: number;
  totalFrames?: number;
  percentage?: number;
}>;
type ActiveRenderJob = RenderJob & Readonly<{ state: "rendering" | "cancel-requested"; progress: RenderJobProgress }>;
export type RenderOutcome = Readonly<
  { state: "complete"; path: string } | { state: "canceled" } | { state: "failed"; frame?: number }
>;
type RenderFailure = Readonly<{
  state: "failed";
  phase: RenderJobPhase;
  code: "render-failed" | "publication-failed";
  message: string;
  frame?: number;
}>;
type TerminalOutcome = Exclude<RenderOutcome, { state: "failed" }> | RenderFailure;
type TerminalRenderJob = RenderJob & TerminalOutcome;

export type RenderCancelResult = "canceled" | "cancel-requested" | "unchanged" | "unknown-job";

export type RenderAdmission =
  | { ok: true; id: RenderJobId }
  | { ok: false; reason: "duplicate-target" | "queue-full" | "queue-closed" };

export type RenderQueueSnapshot = Readonly<{
  queued: readonly QueuedRenderJob[];
  rendering: ActiveRenderJob | null;
  recent: readonly TerminalRenderJob[];
}>;

export type RenderQueueLimits = Readonly<{ queued: number; recent: number }>;

function isFrameNumber(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

export class RenderQueue {
  readonly #queued: QueuedRenderJob[] = [];
  readonly #recent: TerminalRenderJob[] = [];
  readonly #limits: RenderQueueLimits;
  #rendering?: ActiveRenderJob;
  #sequence = 0;
  #closed = false;

  constructor(private readonly launchId: string, limits: RenderQueueLimits) {
    for (const limit of [limits.queued, limits.recent]) {
      if (!Number.isSafeInteger(limit) || limit < 0) {
        throw new RangeError("Render queue limits must be non-negative safe integers.");
      }
    }
    this.#limits = { ...limits };
  }

  enqueue(target: string): RenderAdmission & { reserved?: RenderJob } {
    if (this.#closed) return { ok: false, reason: "queue-closed" };
    if (this.#rendering?.target === target || this.#queued.some((job) => job.target === target)) {
      return { ok: false, reason: "duplicate-target" };
    }
    if (this.#rendering && this.#queued.length >= this.#limits.queued) {
      return { ok: false, reason: "queue-full" };
    }

    const id: RenderJobId = `${this.launchId}:${++this.#sequence}`;
    if (!this.#rendering) return { ok: true, id, reserved: this.#reserve({ id, target }) };
    this.#queued.push({ id, target, state: "queued" });
    return { ok: true, id };
  }

  cancel(id: RenderJobId): RenderCancelResult {
    const active = this.#rendering;
    if (active?.id === id) {
      if (active.state === "cancel-requested" || active.progress.phase === "publication") return "unchanged";
      this.#rendering = { ...active, state: "cancel-requested" };
      return "cancel-requested";
    }

    const index = this.#queued.findIndex((job) => job.id === id);
    if (index < 0) return this.#recent.some((job) => job.id === id) ? "unchanged" : "unknown-job";
    const [queued] = this.#queued.splice(index, 1);
    this.#record(queued, { state: "canceled" });
    return "canceled";
  }

  reportProgress(id: RenderJobId, progress: RenderJobProgress): void {
    if (progress.phase !== "publication") this.#updateProgress(id, progress);
  }

  beginPublication(id: RenderJobId): boolean {
    const { renderedFrames, totalFrames } = this.#rendering?.progress ?? {};
    return this.#updateProgress(id, { phase: "publication", renderedFrames, totalFrames });
  }

  finish(id: RenderJobId, outcome: RenderOutcome): RenderJob | undefined {
    const active = this.#rendering;
    if (active?.id !== id) return;
    if (outcome.state === "complete" && active.progress.phase !== "publication") outcome = { state: "failed" };
    if (outcome.state === "failed") {
      const { phase } = active.progress;
      const { frame } = outcome;
      const publication = phase === "publication";
      this.#record(active, {
        state: "failed", phase,
        code: publication ? "publication-failed" : "render-failed",
        message: publication ? "The render could not be published." : "The render failed.",
        ...(isFrameNumber(frame) ? { frame } : {}),
      });
    } else {
      this.#record(active, outcome);
    }
    this.#rendering = undefined;
    const next = this.#queued.shift();
    return next && this.#reserve(next);
  }

  close(): void {
    this.#closed = true;
    this.#queued.length = 0;
  }

  snapshot(): RenderQueueSnapshot {
    const active = this.#rendering;
    return {
      queued: this.#queued.map((job) => ({ ...job })),
      rendering: active ? { ...active, progress: { ...active.progress } } : null,
      recent: this.#recent.map((job) => ({ ...job })),
    };
  }

  #reserve({ id, target }: RenderJob): RenderJob {
    this.#rendering = { id, target, state: "rendering", progress: { phase: "preparation" } };
    return { id, target };
  }

  #updateProgress(id: RenderJobId, { phase, renderedFrames, totalFrames, percentage }: RenderJobProgress): boolean {
    const active = this.#rendering;
    if (active?.id !== id || active.state !== "rendering") return false;
    if (active.progress.phase === "publication") return phase === "publication";

    const total = isFrameNumber(totalFrames) ? totalFrames : undefined;
    const validRendered = isFrameNumber(renderedFrames) && (total === undefined || renderedFrames <= total);
    this.#rendering = {
      ...active,
      progress: {
        phase,
        ...(validRendered ? { renderedFrames } : {}),
        ...(total !== undefined ? { totalFrames: total } : {}),
        ...(percentage !== undefined && percentage >= 0 && percentage <= 100 ? { percentage } : {}),
      },
    };
    return true;
  }

  #record({ id, target }: RenderJob, outcome: TerminalOutcome): void {
    this.#recent.push({ ...outcome, id, target });
    if (this.#recent.length > this.#limits.recent) this.#recent.shift();
  }
}
