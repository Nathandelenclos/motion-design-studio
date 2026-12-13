import type {
  QueuedRenderJob,
  RenderAdmission,
  RenderJobId,
  RenderQueueSnapshot,
  RunningRenderJob,
  TerminalRenderJob,
} from "../domain/render-job.js";
import type { RenderJobRenderer } from "./ports/render-job-renderer.js";

export class RenderJobQueue {
  readonly #launchId = crypto.randomUUID();
  readonly #pending: QueuedRenderJob[] = [];
  readonly #recent: TerminalRenderJob[] = [];
  readonly #limits: Readonly<{ pending: number; recent: number }>;
  #running?: { job: RunningRenderJob; cancellation: AbortController; done: Promise<void> };
  #sequence = 0;
  #closed = false;

  constructor(
    private readonly projectDirectory: string,
    private readonly renderer: RenderJobRenderer,
    limits: { pending: number; recent: number },
  ) {
    for (const limit of [limits.pending, limits.recent]) {
      if (!Number.isSafeInteger(limit) || limit < 0) {
        throw new RangeError("Render queue limits must be non-negative safe integers.");
      }
    }
    this.#limits = { ...limits };
  }

  /** The caller supplies the canonical target within this launch's project. */
  enqueue(target: string): RenderAdmission {
    if (this.#closed) return { ok: false, reason: "queue-closed" };
    if (this.#running?.job.target === target || this.#pending.some((job) => job.target === target)) {
      return { ok: false, reason: "duplicate-target" };
    }
    if (this.#running && this.#pending.length >= this.#limits.pending) {
      return { ok: false, reason: "queue-full" };
    }

    const id: RenderJobId = `${this.#launchId}:${++this.#sequence}`;
    this.#pending.push({ id, target, state: "queued" });
    if (!this.#running) this.#dispatch();
    return { ok: true, id };
  }

  snapshot(): RenderQueueSnapshot {
    return {
      pending: this.#pending.map((job) => ({ ...job })),
      running: this.#running ? { ...this.#running.job } : null,
      recent: this.#recent.map((job) => ({ ...job })),
    };
  }

  async shutdown(): Promise<void> {
    this.#closed = true;
    this.#pending.length = 0;
    const running = this.#running;
    running?.cancellation.abort();
    await running?.done;
  }

  #dispatch(): void {
    const queued = this.#pending.shift();
    if (!queued) return;
    const job: RunningRenderJob = { ...queued, state: "rendering" };
    const cancellation = new AbortController();
    // Reserve the slot before invoking renderer code.
    const done = Promise.resolve().then(() => this.#render(job, cancellation.signal));
    this.#running = { job, cancellation, done };
  }

  async #render({ id, target }: RunningRenderJob, signal: AbortSignal): Promise<void> {
    let result: TerminalRenderJob;
    try {
      signal.throwIfAborted();
      const path = await this.renderer.render({ projectDirectory: this.projectDirectory, target, signal });
      signal.throwIfAborted();
      result = { id, target, state: "complete", path };
    } catch {
      result = { id, target, state: signal.aborted ? "canceled" : "failed" };
    }

    this.#recent.push(result);
    if (this.#recent.length > this.#limits.recent) this.#recent.shift();
    this.#running = undefined;
    this.#dispatch();
  }
}
