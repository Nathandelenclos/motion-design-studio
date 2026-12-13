export const pipelineStates = ["fresh", "stale", "missing"] as const;
export type PipelineState = (typeof pipelineStates)[number];

export function pipelineStep(
  step: string,
  state: PipelineState,
  reason: string,
  nextCommand: string[] | null = null,
  sceneId?: string,
) {
  return { step, ...(sceneId === undefined ? {} : { sceneId }), state, reason, nextCommand };
}
