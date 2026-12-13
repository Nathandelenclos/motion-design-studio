import { hash } from "node:crypto";
import { checkRenderApproval } from "../../domain/render-job.js";
import type { RenderJobQueue } from "../render-job-queue.js";

export class StartRenderJobUseCase {
  constructor(private readonly queue: Pick<RenderJobQueue, "prepare" | "enqueue">) {}

  async execute({ videoSlug, approvedRevision, approvalExpiresAt }: {
    videoSlug: string;
    approvedRevision?: string;
    approvalExpiresAt?: number;
  }) {
    const expected = await this.queue.prepare(videoSlug);
    const approval = checkRenderApproval(expected, approvedRevision, (value) => hash("sha256", value));
    if (!approval.ok) return approval;
    if (approvalExpiresAt !== undefined && approvalExpiresAt <= Date.now()) {
      return { ok: false, reason: "expired-approval" } as const;
    }
    return this.queue.enqueue(expected);
  }
}
