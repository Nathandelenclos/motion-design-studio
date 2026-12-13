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

function overlap(
  { startFrame, durationInFrames }: NarrationInterval,
  from: number,
  to: number,
) {
  const start = Math.max(startFrame, from);
  const end = Math.min(startFrame + durationInFrames, to);
  return start < end ? { start, end } : undefined;
}

export function musicDuckingRanges(
  bed: Pick<MusicBedEnvelope, "startFrame" | "endFrame">,
  narration: readonly NarrationInterval[],
) {
  const ranges = narration
    .flatMap((voice) => overlap(voice, bed.startFrame, bed.endFrame) ?? [])
    .sort((left, right) => left.start - right.start);
  const merged: typeof ranges = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push(range);
  }
  return merged;
}

export function musicBedVolume(
  bed: MusicBedEnvelope,
  frame: number,
  narration: readonly NarrationInterval[],
  duckingAmount: number,
): number {
  if (frame < bed.startFrame || frame >= bed.endFrame) return 0;

  const fadeIn = bed.fadeInFrames === 0 ? 1 : (frame - bed.startFrame) / bed.fadeInFrames;
  const fadeOut = bed.fadeOutFrames === 0 ? 1 : (bed.endFrame - 1 - frame) / bed.fadeOutFrames;
  const speaking = narration.some((voice) => overlap(voice, frame, frame + 1)?.start === frame);
  return bed.volume * Math.min(1, fadeIn, fadeOut) * (speaking ? 1 - duckingAmount : 1);
}
