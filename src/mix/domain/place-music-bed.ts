import type { MusicBedEnvelope } from "./music-bed-volume.js";

export type MusicBed = Readonly<{ file: string }> & MusicBedEnvelope;

type MusicBedTiming = Readonly<{
  startSeconds: number;
  endSeconds: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  volume: number;
}>;

export function placeMusicBed(
  file: string,
  bed: MusicBedTiming,
  { fps, durationInFrames }: Readonly<{ fps: number; durationInFrames: number }>,
): MusicBed | null {
  const frameAt = (seconds: number) => Math.ceil(Number((seconds * fps).toFixed(6)));
  const startFrame = frameAt(bed.startSeconds);
  const endFrame = Math.min(durationInFrames, frameAt(bed.endSeconds));
  if (startFrame >= endFrame) return null;

  return {
    file,
    startFrame,
    endFrame,
    fadeInFrames: bed.fadeInSeconds * fps,
    fadeOutFrames: bed.fadeOutSeconds * fps,
    volume: bed.volume,
  };
}
