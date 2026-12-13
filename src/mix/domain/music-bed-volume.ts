export type MusicBedEnvelope = Readonly<{
  startFrame: number;
  endFrame: number;
  fadeInFrames: number;
  fadeOutFrames: number;
  volume: number;
}>;

export type NarrationInterval = Readonly<{
  startFrame: number;
  durationInFrames: number;
}>;

export function musicBedVolume(
  bed: MusicBedEnvelope,
  frame: number,
  narration: readonly NarrationInterval[],
  duckingAmount: number,
): number {
  if (frame < bed.startFrame || frame >= bed.endFrame) return 0;

  const fadeIn = bed.fadeInFrames === 0 ? 1 : (frame - bed.startFrame) / bed.fadeInFrames;
  const fadeOut = bed.fadeOutFrames === 0 ? 1 : (bed.endFrame - 1 - frame) / bed.fadeOutFrames;
  const speaking = narration.some(
    ({ startFrame, durationInFrames }) =>
      frame >= startFrame && frame < startFrame + durationInFrames,
  );
  return bed.volume * Math.min(1, fadeIn, fadeOut) * (speaking ? 1 - duckingAmount : 1);
}
