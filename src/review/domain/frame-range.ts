export type FrameRange = { startFrame: number; endFrame: number };

export function isOrderedFrameRange({
  startFrame,
  endFrame,
}: FrameRange): boolean {
  return startFrame <= endFrame;
}
