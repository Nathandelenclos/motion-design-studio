export type SceneMidpoint = Readonly<{ sceneId: string; frame: number }>;

export function sceneMidpoints(
  scenes: readonly Readonly<{ id: string; from: number; durationInFrames: number }>[],
) {
  const midpoints: SceneMidpoint[] = [];
  for (const [index, { id, from, durationInFrames }] of scenes.entries()) {
    if (durationInFrames < 1) return { ok: false, sceneId: id, sceneNumber: index + 1 } as const;
    midpoints.push({ sceneId: id, frame: from + Math.floor(durationInFrames / 2) });
  }
  return { ok: true, midpoints } as const;
}
