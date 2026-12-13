import { BeatGridProvider } from "../music/interface/remotion/beat-grid-provider.js";
import { type ComponentType, createElement } from "react";
import {
  type AnyZodObject,
  Composition,
  Html5Audio,
  registerRoot,
  Sequence,
  staticFile,
} from "remotion";
import { MusicBeds } from "../mix/interface/remotion/music-beds.js";
import type { WordTiming } from "../narration/index.js";
import { SubtitleOverlay } from "../render/interface/remotion/subtitle-overlay.js";
import type { VideoComposition } from "../render/index.js";
import type { BakedPhysicsAsset } from "../staging/index.js";
import { PhysicsRenderGate } from "../staging/interface/remotion/physics-provider.js";
import { useProductShotPreset } from "../staging/interface/remotion/use-product-shot-preset.js";
import {
  readTheme,
  type Theme,
  ThemeProvider,
  useTheme,
} from "../theme/interface/remotion/theme-provider.js";

export {
  readTheme,
  type Theme,
  ThemeProvider,
  ThemeSound,
  type ThemeTokens,
  useTheme,
} from "../theme/interface/remotion/theme-provider.js";
export { decodePhysicsBake, type PhysicsBake, useBakedTransform } from "../staging/interface/remotion/physics-replay.js";
export { loadPhysicsBakes, PhysicsBakesProvider, usePhysicsBake } from "../staging/interface/remotion/physics-provider.js";
export { BeatGridProvider, useBeatGrid } from "../music/interface/remotion/beat-grid-provider.js";
export { type BeatGrid, snapToBeat } from "../music/domain/beat-grid.js";
export type { VideoComposition, WordTiming };
export type SceneTimingProps = { wordTimings: readonly WordTiming[]; sceneStartFrame?: number };
export type VideoCompositionProps = { video: VideoComposition };

export function useProductShot() {
  return useProductShotPreset(useTheme().tokens);
}

type VideoCompositionsProps = {
  videos: readonly VideoComposition[];
  component: ComponentType<VideoCompositionProps>;
};

export function registerVideoCompositions(
  videos: readonly VideoComposition[],
  component: ComponentType<VideoCompositionProps>,
  { tokens, sounds, physicsBakes = [] }: {
    tokens: unknown;
    sounds?: unknown;
    physicsBakes?: readonly BakedPhysicsAsset[];
  },
): void {
  const theme = readTheme(tokens, sounds);
  const themedScene = ThemedScene.bind(null, { component, theme, physicsBakes });
  registerRoot(VideoCompositions.bind(null, { videos, component: themedScene }));
}

function ThemedScene(
  { component, theme, physicsBakes }: {
    component: ComponentType<VideoCompositionProps>;
    theme: Theme;
    physicsBakes: readonly BakedPhysicsAsset[];
  },
  props: VideoCompositionProps,
) {
  const { musicBeds, narration, soundEffects, captions, burnSubtitles, fps } = props.video;
  const scene = createElement(
    ThemeProvider,
    { theme },
    createElement(BeatGridProvider, { grids: props.video.beatGrids }, createElement(component, props)),
    narration?.map(({ sceneId, path, startFrame, durationInFrames }) =>
      path && createElement(
        Sequence,
        { key: sceneId ?? path, name: sceneId, from: startFrame, durationInFrames, layout: "none" },
        createElement(Html5Audio, { src: staticFile(path) }),
      ),
    ),
    musicBeds &&
      createElement(MusicBeds, {
        beds: musicBeds,
        narration: narration ?? [],
        duckingAmount: theme.musicDucking,
      }),
    soundEffects?.map(({ path, cue, startFrame, durationInFrames }, index) =>
      createElement(
        Sequence,
        { key: `sfx-${index}`, name: cue ?? path, from: startFrame, durationInFrames, layout: "none" },
        createElement(Html5Audio, { src: staticFile(path) }),
      ),
    ),
    burnSubtitles && captions && createElement(SubtitleOverlay, { captions, fps, tokens: theme.tokens }),
  );
  return physicsBakes.length > 0 ? createElement(PhysicsRenderGate, { assets: physicsBakes }, scene) : scene;
}

function VideoCompositions({ videos, component }: VideoCompositionsProps) {
  return videos.map((video) =>
    createElement(Composition<AnyZodObject, VideoCompositionProps>, {
      key: video.id,
      id: video.id,
      component,
      defaultProps: { video },
      calculateMetadata: ({ props }) => ({
        width: video.format.width,
        height: video.format.height,
        fps: video.fps,
        durationInFrames: video.durationInFrames,
        defaultCodec: video.codec,
        props: { ...props, video },
      }),
    }),
  );
}
