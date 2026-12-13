import type { RenderJobPhase, RenderJobProgress } from "../../domain/render-job.js";

export class RenderJobError extends Error {
  constructor(message: string, readonly frame?: number) {
    super(message);
  }
}

export interface RenderJobRenderer {
  /**
   * Settle after cleanup. Reject with signal.reason if cancellation wins.
   * If publication wins, report its actual outcome. Return the project-relative path on success.
   */
  render(input: {
    projectDirectory: string;
    target: string;
    signal: AbortSignal;
    reportProgress(progress: RenderJobProgress & { phase: Exclude<RenderJobPhase, "publication"> }): void;
    /** Publish only after this grants entry. Discard staged files when it returns false. */
    beginPublication(): boolean;
  }): Promise<string>;
}
