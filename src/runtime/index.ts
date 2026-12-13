import { type ComponentType, createElement } from "react";
import { type AnyZodObject, Composition, registerRoot } from "remotion";
import type { VideoComposition } from "../render/index.js";

export type { VideoComposition };
export type VideoCompositionProps = { video: VideoComposition };

type VideoCompositionsProps = {
  videos: readonly VideoComposition[];
  component: ComponentType<VideoCompositionProps>;
};

export function registerVideoCompositions(
  videos: readonly VideoComposition[],
  component: ComponentType<VideoCompositionProps>,
): void {
  registerRoot(VideoCompositions.bind(null, { videos, component }));
}

function VideoCompositions({ videos, component }: VideoCompositionsProps) {
  return videos.map((video) =>
    createElement(Composition<AnyZodObject, VideoCompositionProps>, {
      key: video.id,
      id: video.id,
      component,
      defaultProps: { video },
      calculateMetadata: () => ({
        width: video.format.width,
        height: video.format.height,
        fps: video.fps,
        durationInFrames: video.durationInFrames,
        defaultCodec: video.codec,
        props: { video },
      }),
    }),
  );
}
