import {
  type RenderAdmission,
  type RenderCancelResult,
  type RenderJob,
  type RenderJobId,
  type RenderOutcome,
  RenderQueue,
  type RenderQueueLimits,
  type RenderQueueSnapshot,
} from "../domain/render-job.js";
import { RenderJobError, type RenderJobRenderer } from "./ports/render-job-renderer.js";

type RenderJobQueuePorts = Readonly<{ renderer: RenderJobRenderer; id(): string }>;
export type RenderQueueShutdown = "stopped" | "cleanup-pending";
const SHUTDOWN_TIMEOUT_MS = 10_000;

export class RenderJobQueue {
  readonly #queue: RenderQueue;
  #activeRender?: { id: RenderJobId; cancellation: AbortController; done: Promise<void> };
  #shutdown?: Promise<RenderQueueShutdown>;

  constructor(
    private readonly projectDirectory: string,
    private readonly ports: RenderJobQueuePorts,
    limits: RenderQueueLimits,
  ) {
    this.#queue = new RenderQueue(ports.id(), limits);
  }

  /** The caller supplies the canonical output within this launch's project. */
  enqueue(target: string): RenderAdmission {
    const admission = this.#queue.enqueue(target);
    if (!admission.ok) return admission;
    this.#dispatch(admission.reserved);
    return { ok: true, id: admission.id };
  }

  cancel(id: RenderJobId): RenderCancelResult {
    const result = this.#queue.cancel(id);
    if (result === "cancel-requested") this.#activeRender?.cancellation.abort();
    return result;
  }

  snapshot(): RenderQueueSnapshot {
    return this.#queue.snapshot();
  }

  shutdown(): Promise<RenderQueueShutdown> {
    this.#queue.close();
    const active = this.#activeRender;
    if (!active) return Promise.resolve("stopped");
    if (this.#shutdown) return this.#shutdown;

    const { promise, resolve } = Promise.withResolvers<RenderQueueShutdown>();
    this.#shutdown = promise;
    const timer = setTimeout(() => resolve("cleanup-pending"), SHUTDOWN_TIMEOUT_MS);
    void active.done.then(() => {
      clearTimeout(timer);
      resolve("stopped");
    });
    this.cancel(active.id);
    return promise;
  }

  #dispatch(job: RenderJob | undefined): void {
    if (!job) return;
    const cancellation = new AbortController();
    // Register the worker before calling the renderer.
    const done = Promise.resolve().then(() => this.#render(job, cancellation.signal));
    this.#activeRender = { id: job.id, cancellation, done };
  }

  async #render({ id, target }: RenderJob, signal: AbortSignal): Promise<void> {
    let outcome: RenderOutcome;
    try {
      signal.throwIfAborted();
      const path = await this.ports.renderer.render({
        projectDirectory: this.projectDirectory,
        target,
        signal,
        reportProgress: (progress) => this.#queue.reportProgress(id, progress),
        beginPublication: () => this.#queue.beginPublication(id),
      });
      outcome = { state: "complete", path };
    } catch (error) {
      outcome = signal.aborted && error === signal.reason
        ? { state: "canceled" }
        : { state: "failed", frame: error instanceof RenderJobError ? error.frame : undefined };
    }

    const next = this.#queue.finish(id, outcome);
    this.#activeRender = undefined;
    this.#dispatch(next);
  }
}
