import { videoFileSchema } from "../../../project/index.js";
import {
  type CheckScriptUseCase,
  type Script,
  ScriptError,
  sceneDurationSeconds,
} from "../../../script/index.js";
import type { VideoFiles } from "../ports/video-files.js";

export type VideoComposition = Readonly<{
  id: string;
  title: string;
  format: Readonly<{ width: number; height: number }>;
  fps: number;
  codec: "h264";
  durationInFrames: number;
}>;

type VideoCompositionError = Readonly<
  | {
      code:
        | "unreadable-videos-directory"
        | "unreadable-video-file"
        | "invalid-video-slug"
        | "invalid-video-json"
        | "invalid-video-script";
      path: string;
    }
  | {
      code: "invalid-video-file";
      path: string;
      fields: readonly Readonly<{ path: string; message: string }>[];
    }
>;

type PrepareVideoCompositionsInput = Readonly<{ projectDirectory: string }>;
type PrepareVideoCompositionsResult = Readonly<{
  videos: readonly VideoComposition[];
  errors: readonly VideoCompositionError[];
}>;

export class PrepareVideoCompositionsUseCase {
  constructor(
    private readonly videoFiles: VideoFiles,
    private readonly checkScript: Pick<CheckScriptUseCase, "execute">,
  ) {}

  async execute({
    projectDirectory,
  }: PrepareVideoCompositionsInput): Promise<PrepareVideoCompositionsResult> {
    const files = await this.videoFiles.list(projectDirectory);
    if (files === null) {
      return {
        videos: [],
        errors: [{ code: "unreadable-videos-directory", path: "videos" }],
      };
    }

    const videos: VideoComposition[] = [];
    const errors: VideoCompositionError[] = [];
    for (const { slug, contents } of files) {
      const path = `videos/${slug}/video.json`;
      if (!/^[a-zA-Z0-9\u4e00-\u9fff-]+$/.test(slug)) {
        errors.push({ code: "invalid-video-slug", path });
        continue;
      }
      if (contents === null) {
        errors.push({ code: "unreadable-video-file", path });
        continue;
      }

      let data: unknown;
      try {
        data = JSON.parse(contents);
      } catch {
        errors.push({ code: "invalid-video-json", path });
        continue;
      }

      const parsed = videoFileSchema.safeParse(data);
      if (!parsed.success) {
        errors.push({
          code: "invalid-video-file",
          path,
          fields: parsed.error.issues.map((issue) => ({
            path: issue.path.map(String).join("."),
            message: issue.code === "unrecognized_keys" ? "Unexpected fields." : issue.message,
          })),
        });
        continue;
      }

      const { title, format, fps, render } = parsed.data;
      const scriptPath = `videos/${slug}/script.json`;
      let script: Script;
      try {
        script = await this.checkScript.execute({
          projectRoot: projectDirectory,
          videoSlug: slug,
        });
      } catch (error) {
        if (!(error instanceof ScriptError)) throw error;
        errors.push({ code: "invalid-video-script", path: scriptPath });
        continue;
      }

      const durationInSeconds = script.scenes.reduce(
        (total, scene) => total + sceneDurationSeconds(scene),
        0,
      );
      const durationInFrames = Math.max(1, Math.ceil(Number((durationInSeconds * fps).toFixed(6))));
      if (!Number.isSafeInteger(durationInFrames)) {
        errors.push({ code: "invalid-video-script", path: scriptPath });
        continue;
      }

      videos.push({
        id: slug,
        title,
        format,
        fps,
        codec: render.codec,
        durationInFrames,
      });
    }
    return { videos, errors };
  }
}
