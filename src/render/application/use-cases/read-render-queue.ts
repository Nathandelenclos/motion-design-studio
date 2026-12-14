import type { RenderQueueSnapshot } from "../../domain/render-job.js";
import type { RenderJobQueue } from "../render-job-queue.js";

export class ReadRenderQueueUseCase {
  constructor(private readonly queue: Pick<RenderJobQueue, "revision" | "snapshot"> | undefined) {}

  execute(): RenderQueueSnapshot & { available: boolean; revision: number } {
    const queue = this.queue;
    return queue
      ? { available: true, revision: queue.revision, ...queue.snapshot() }
      : { available: false, revision: 0, queued: [], rendering: null, recent: [] };
  }
}
