import {
  type RenderAdmission,
  type RenderingRenderJob,
  type RenderOutcome,
  RenderQueue,
  type RenderQueueLimits,
  type RenderQueueSnapshot,
} from "../domain/render-job.js";
import type { RenderJobRenderer } from "./ports/render-job-renderer.js";

type RenderJobQueuePorts = Readonly<{ renderer: RenderJobRenderer; id(): string }>;

export class RenderJobQueue {
  readonly #queue: RenderQueue;
  #activeRender?: { cancellation: AbortController; done: Promise<void> };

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
    if (admission.ok) this.#dispatch();
    return admission;
  }

  snapshot(): RenderQueueSnapshot {
    return this.#queue.snapshot();
  }

  async shutdown(): Promise<void> {
    this.#queue.close();
    const activeRender = this.#activeRender;
    activeRender?.cancellation.abort();
    await activeRender?.done;
  }

  #dispatch(): void {
    const job = this.#queue.startNext();
    if (!job) return;
    const cancellation = new AbortController();
    // Register the worker before calling the renderer.
    const done = Promise.resolve().then(() => this.#render(job, cancellation.signal));
    this.#activeRender = { cancellation, done };
  }

  async #render({ id, target }: RenderingRenderJob, signal: AbortSignal): Promise<void> {
    let outcome: RenderOutcome;
    try {
      signal.throwIfAborted();
      const path = await this.ports.renderer.render({ projectDirectory: this.projectDirectory, target, signal });
      outcome = { state: "complete", path };
    } catch (error) {
      outcome = { state: signal.aborted && error === signal.reason ? "canceled" : "failed" };
    }

    this.#queue.finish(id, outcome);
    this.#activeRender = undefined;
    this.#dispatch();
  }
}
