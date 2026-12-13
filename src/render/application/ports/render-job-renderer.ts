import type { RenderJobPhase, RenderJobProgress } from "../../domain/render-job.js";
import type { RenderPublicationResult, StagedRender } from "./render-publication.js";

export class RenderJobError extends Error {
  constructor(message: string, readonly frame?: number) {
    super(message);
  }
}

type RenderJobInput = {
  projectDirectory: string;
  target: string;
  signal: AbortSignal;
  reportProgress(progress: RenderJobProgress & { phase: Exclude<RenderJobPhase, "publication"> }): void;
  /** Publish only after this grants entry. Discard staged files when it returns false. */
  beginPublication(): boolean;
};

export interface RenderJobRenderer {
  /**
   * Settle after cleanup. Reject with signal.reason if cancellation wins.
   * If publication wins, report its actual outcome. Return the project-relative path on success.
   */
  render(input: RenderJobInput): Promise<string>;
}

export interface GuardedRenderJobRenderer {
  /**
   * Settle after worker cleanup. Reject with signal.reason if cancellation wins.
   * If publication wins, await the parent publisher before cleaning up the staged output.
   * A rejection after successful publication leaves worker cleanup uncertain.
   */
  render(input: RenderJobInput & {
    videoSlug: string;
    /** The parent calls this once with verified staged output. */
    publish(staged: StagedRender): Promise<RenderPublicationResult>;
  }): Promise<void>;
}
