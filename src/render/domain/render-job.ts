export type RenderJobId = `${string}:${number}`;

type RenderJob = Readonly<{ id: RenderJobId; target: string }>;

export type QueuedRenderJob = RenderJob & Readonly<{ state: "queued" }>;
export type RenderingRenderJob = RenderJob & Readonly<{ state: "rendering" }>;
export type RenderOutcome = Readonly<
  { state: "complete"; path: string } | { state: "failed" | "canceled" }
>;
type TerminalRenderJob = RenderJob & RenderOutcome;

export type RenderAdmission =
  | { ok: true; id: RenderJobId }
  | { ok: false; reason: "duplicate-target" | "queue-full" | "queue-closed" };

export type RenderQueueSnapshot = Readonly<{
  queued: readonly QueuedRenderJob[];
  rendering: RenderingRenderJob | null;
  recent: readonly TerminalRenderJob[];
}>;

export type RenderQueueLimits = Readonly<{ queued: number; recent: number }>;

export class RenderQueue {
  readonly #queued: QueuedRenderJob[] = [];
  readonly #recent: TerminalRenderJob[] = [];
  readonly #limits: RenderQueueLimits;
  #rendering?: RenderingRenderJob;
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

  enqueue(target: string): RenderAdmission {
    if (this.#closed) return { ok: false, reason: "queue-closed" };
    if (this.#rendering?.target === target || this.#queued.some((job) => job.target === target)) {
      return { ok: false, reason: "duplicate-target" };
    }
    const capacity = this.#rendering ? this.#limits.queued : this.#limits.queued + 1;
    if (this.#queued.length >= capacity) {
      return { ok: false, reason: "queue-full" };
    }

    const id: RenderJobId = `${this.launchId}:${++this.#sequence}`;
    this.#queued.push({ id, target, state: "queued" });
    return { ok: true, id };
  }

  startNext(): RenderingRenderJob | undefined {
    if (this.#rendering) return;
    const queued = this.#queued.shift();
    if (!queued) return;
    this.#rendering = { ...queued, state: "rendering" };
    return { ...this.#rendering };
  }

  finish(id: RenderJobId, outcome: RenderOutcome): void {
    if (this.#rendering?.id !== id) return;
    this.#recent.push({ ...outcome, id, target: this.#rendering.target });
    if (this.#recent.length > this.#limits.recent) this.#recent.shift();
    this.#rendering = undefined;
  }

  close(): void {
    this.#closed = true;
    this.#queued.length = 0;
  }

  snapshot(): RenderQueueSnapshot {
    return {
      queued: this.#queued.map((job) => ({ ...job })),
      rendering: this.#rendering ? { ...this.#rendering } : null,
      recent: this.#recent.map((job) => ({ ...job })),
    };
  }
}
