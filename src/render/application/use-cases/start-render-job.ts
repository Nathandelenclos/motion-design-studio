import { hash } from "node:crypto";
import { checkRenderApproval, checkRenderApprovalExpiry } from "../../domain/render-job.js";
import type { RenderJobQueue } from "../render-job-queue.js";

export class StartRenderJobUseCase {
  constructor(
    private readonly queue: Pick<RenderJobQueue, "prepare" | "enqueue">,
    private readonly now: () => number,
  ) {}

  async execute({ videoSlug, approvedRevision, approvalExpiresAt }: {
    videoSlug: string;
    approvedRevision?: string;
    approvalExpiresAt?: number;
  }) {
    const expected = await this.queue.prepare(videoSlug);
    const approval = checkRenderApproval(expected, approvedRevision, (value) => hash("sha256", value));
    if (!approval.ok) return approval;
    const expiry = checkRenderApprovalExpiry(approvalExpiresAt, this.now());
    if (!expiry.ok) return expiry;
    return this.queue.enqueue(expected);
  }
}
