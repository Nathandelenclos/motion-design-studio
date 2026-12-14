import {
  type RenderAdmission,
  type RenderCancelResult,
  type RenderJobId,
  type RenderOutcome,
  type RenderPublicationExpectation,
  type RenderReservation,
  RenderQueue,
  type RenderQueueLimits,
  type RenderQueueSnapshot,
} from "../domain/render-job.js";
import { RenderJobError, type GuardedRenderJobRenderer } from "./ports/render-job-renderer.js";
import type { RenderPublication, RenderPublicationResult } from "./ports/render-publication.js";

type RenderJobQueuePorts = Readonly<{ renderer: GuardedRenderJobRenderer; publication: RenderPublication; id(): string }>;
export type RenderQueueShutdown = "stopped" | "cleanup-pending";
const SHUTDOWN_TIMEOUT_MS = 10_000;

export class RenderJobQueue {
  readonly #queue: RenderQueue;
  readonly #changes = new EventTarget();
  #notifiedRevision = 0;
  #activeRender?: { id: RenderJobId; cancellation: AbortController; done: Promise<boolean> };
  #shutdown?: Promise<RenderQueueShutdown>;

  constructor(
    private readonly projectDirectory: string,
    private readonly ports: RenderJobQueuePorts,
    limits: RenderQueueLimits,
  ) {
    this.#queue = new RenderQueue(ports.id(), limits);
  }

  prepare(videoSlug: string): Promise<RenderPublicationExpectation> {
    return this.ports.publication.prepare(this.projectDirectory, videoSlug);
  }

  enqueue(expected: RenderPublicationExpectation): RenderAdmission {
    const admission = this.#queue.enqueue(expected);
    if (!admission.ok) return admission;
    this.#dispatch(admission.reserved);
    this.#notify();
    return { ok: true, id: admission.id };
  }

  cancel(id: RenderJobId): RenderCancelResult {
    const result = this.#queue.cancel(id);
    if (result === "cancel-requested") this.#activeRender?.cancellation.abort();
    this.#notify();
    return result;
  }

  get revision(): number {
    return this.#queue.revision;
  }

  snapshot(): RenderQueueSnapshot {
    return this.#queue.snapshot();
  }

  subscribe(listener: () => void): () => void {
    this.#changes.addEventListener("change", listener);
    return () => this.#changes.removeEventListener("change", listener);
  }

  shutdown(): Promise<RenderQueueShutdown> {
    this.#queue.close();
    const active = this.#activeRender;
    if (!active) return Promise.resolve("stopped");
    if (this.#shutdown) return this.#shutdown;

    const { promise, resolve } = Promise.withResolvers<RenderQueueShutdown>();
    this.#shutdown = promise;
    const timer = setTimeout(() => resolve("cleanup-pending"), SHUTDOWN_TIMEOUT_MS);
    void active.done.then((cleaned) => {
      if (!cleaned) return;
      clearTimeout(timer);
      resolve("stopped");
    });
    this.cancel(active.id);
    return promise;
  }

  #notify(): void {
    const revision = this.revision;
    if (revision === this.#notifiedRevision) return;
    this.#notifiedRevision = revision;
    this.#changes.dispatchEvent(new Event("change"));
  }

  #dispatch(job: RenderReservation | undefined): void {
    if (!job) return;
    const cancellation = new AbortController();
    // Register the worker before calling the renderer.
    const done = Promise.resolve().then(() => this.#render(job, cancellation.signal));
    this.#activeRender = { id: job.id, cancellation, done };
  }

  async #render({ id, target, expected }: RenderReservation, signal: AbortSignal): Promise<boolean> {
    let outcome: RenderOutcome;
    let publication: Promise<RenderPublicationResult | undefined> | undefined;
    let workerCleaned = false;
    try {
      signal.throwIfAborted();
      await this.ports.publication.verify(this.projectDirectory, expected);
      signal.throwIfAborted();
      let entered = false;
      await this.ports.renderer.render({
        projectDirectory: this.projectDirectory,
        videoSlug: expected.videoSlug,
        target,
        signal,
        reportProgress: (progress) => {
          this.#queue.reportProgress(id, progress);
          this.#notify();
        },
        beginPublication: () => {
          entered = this.#queue.beginPublication(id);
          this.#notify();
          return entered;
        },
        publish: async (staged) => {
          if (!entered || publication || !this.#queue.beginPublication(id)) {
            throw new RenderJobError("Publication was not authorized.");
          }
          const result = Promise.resolve().then(() => this.ports.publication.publish(this.projectDirectory, expected, staged));
          publication = result.catch(() => undefined);
          return result;
        },
      });
      workerCleaned = true;
      outcome = { state: "failed" };
    } catch (error) {
      outcome = signal.aborted && error === signal.reason
        ? { state: "canceled" }
        : { state: "failed", frame: error instanceof RenderJobError ? error.frame : undefined };
    }

    const result = publication && await publication;
    if (result) {
      outcome = result.status === "cleanup-uncertain" || !workerCleaned ? { state: "cleanup-uncertain", output: result.output }
        : { state: "complete", path: result.output };
    }
    const next = this.#queue.finish(id, outcome);
    if (outcome.state === "cleanup-uncertain") {
      this.#notify();
      return false;
    }
    this.#activeRender = undefined;
    this.#dispatch(next);
    this.#notify();
    return true;
  }
}
