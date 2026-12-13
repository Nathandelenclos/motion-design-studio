export type SoundEffectPlacement = Readonly<{
  path: string;
  durationInFrames: number;
}> & (
  Readonly<{ frame: number; sceneId?: string; cue?: never }> |
  Readonly<{ sceneId: string; cue: string; frame?: never }>
);

export type SoundEffect = Readonly<{
  path: string;
  startFrame: number;
  durationInFrames: number;
  sceneId?: string;
  cue?: string;
}>;

type SceneInterval = Readonly<{
  id: string; from: number; durationInFrames: number;
  cues?: Readonly<Record<string, number>>;
}>;

export function placeSoundEffect(
  placement: SoundEffectPlacement,
  scenes: readonly SceneInterval[],
  videoFrames: number,
): SoundEffect | undefined {
  let startFrame: number;
  if (placement.sceneId !== undefined) {
    const scene = scenes.find(({ id }) => id === placement.sceneId);
    if (!scene) return undefined;
    const { cues } = scene;
    const frame = placement.cue === undefined ? placement.frame
      : cues && Object.hasOwn(cues, placement.cue) ? cues[placement.cue] : undefined;
    if (frame === undefined || frame >= scene.durationInFrames) return undefined;
    startFrame = scene.from + frame;
  } else {
    if (placement.frame === undefined) return undefined;
    startFrame = placement.frame;
  }
  if (startFrame >= videoFrames) return undefined;
  return {
    path: placement.path,
    startFrame,
    durationInFrames: Math.min(placement.durationInFrames, videoFrames - startFrame),
    ...(placement.sceneId !== undefined && { sceneId: placement.sceneId, cue: placement.cue }),
  };
}
