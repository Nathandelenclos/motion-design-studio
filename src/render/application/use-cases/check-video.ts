import { sceneMidpoints } from "../../domain/scene-midpoints.js";
import { RenderError, type VideoChecker } from "../ports/video-renderer.js";
import type { PrepareVideoCompositionsUseCase } from "./prepare-video-compositions.js";
import { requireVideoComposition } from "./render-video.js";

export class CheckVideoUseCase {
  constructor(
    private readonly prepareVideoCompositions: PrepareVideoCompositionsUseCase["execute"],
    private readonly checker: VideoChecker,
  ) {}

  async execute(input: {
    projectDirectory: string;
    videoSlug: string;
    reportProgress?: Parameters<VideoChecker["check"]>[0]["reportProgress"];
  }) {
    const video = await requireVideoComposition(this.prepareVideoCompositions, {
      ...input,
      includeScriptDiagnostic: true,
    });
    const result = sceneMidpoints(video.scenes);
    if (!result.ok) {
      throw new RenderError(
        "check-failed",
        `videos/${video.id}/script.json: Scene ${result.sceneNumber} (${result.sceneId}) has no display frame.`,
      );
    }
    return this.checker.check({ ...input, video, midpoints: result.midpoints });
  }
}
