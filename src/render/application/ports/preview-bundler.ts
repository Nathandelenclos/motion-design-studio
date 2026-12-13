import type { VideoComposition } from "../use-cases/prepare-video-compositions.js";

export type PreviewVideo = Pick<VideoComposition, "id" | "fps" | "durationInFrames" | "scenes">;

export interface PreviewBundler {
  build(video: PreviewVideo, directory: string): Promise<void>;
}
