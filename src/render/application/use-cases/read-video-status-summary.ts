import { summarizeVideoStatus } from "../../domain/video-status.js";
import type { ReadVideoStatusUseCase, VideoStatusInput } from "./read-video-status.js";

export { studioPipelineSteps } from "../../domain/video-status.js";

export class ReadVideoStatusSummaryUseCase {
  constructor(private readonly videoStatus: Pick<ReadVideoStatusUseCase, "execute">) {}

  async execute(input: VideoStatusInput) {
    const { videoSlug, steps } = await this.videoStatus.execute(input);
    return summarizeVideoStatus(videoSlug, steps);
  }
}
