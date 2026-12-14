import type { RenderJobId } from "../../domain/render-job.js";
import type { RenderJobQueue } from "../render-job-queue.js";

export class CancelRenderJobUseCase {
  constructor(private readonly queue: Pick<RenderJobQueue, "cancel"> | undefined) {}

  execute({ id }: { id: RenderJobId }) {
    return this.queue?.cancel(id) ?? "unknown-job";
  }
}
