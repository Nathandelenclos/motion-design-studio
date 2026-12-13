export type Scene = Readonly<{
  id: string;
  narration: string;
  intent: string;
  targetDurationSeconds: number;
  visualNotes: string;
}>;

export type Script = Readonly<{ scenes: readonly Scene[] }>;

export function sceneDurationSeconds(
  scene: Pick<Scene, "targetDurationSeconds">,
  narrationClipDurationSeconds?: number,
): number {
  const duration = narrationClipDurationSeconds ?? scene.targetDurationSeconds;
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new RangeError("A scene duration must be finite and positive.");
  }
  return duration;
}
