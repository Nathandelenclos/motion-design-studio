import { createHash } from "node:crypto";
import type { RenderJobQueue } from "../render-job-queue.js";

export class StartRenderJobUseCase {
  constructor(private readonly queue: Pick<RenderJobQueue, "prepare" | "enqueue">) {}

  async execute({ videoSlug, approvedRevision }: { videoSlug: string; approvedRevision?: string }) {
    const expected = await this.queue.prepare(videoSlug);
    const targets = [expected.media, expected.receipt];
    if (approvedRevision !== undefined || targets.some(({ revision }) => revision !== null)) {
      const currentRevision = createHash("sha256")
        .update(JSON.stringify(targets.map(({ path, revision, parents }) => [path, revision, parents])))
        .digest("hex");
      if (approvedRevision === undefined) {
        return {
          ok: false,
          reason: "confirmation-required",
          currentRevision,
          targets: targets.map(({ path, revision }) => ({ path, revision })),
        } as const;
      }
      if (approvedRevision !== currentRevision) return { ok: false, reason: "stale-approval" } as const;
    }
    return this.queue.enqueue(expected);
  }
}
