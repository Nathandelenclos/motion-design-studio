import { videoFileSchema } from "../../../project/index.js";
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
        | "invalid-video-json";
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
  constructor(private readonly videoFiles: VideoFiles) {}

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
      // TODO(MDS-19): Sum the script context's sceneDurationSeconds values, then convert to frames.
      videos.push({
        id: slug,
        title,
        format,
        fps,
        codec: render.codec,
        durationInFrames: fps * 3,
      });
    }
    return { videos, errors };
  }
}
