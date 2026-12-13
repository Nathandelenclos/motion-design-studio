export interface RenderJobRenderer {
  /**
   * Settle after cleanup. Reject with signal.reason if cancellation wins.
   * If publication wins, report its actual outcome. Return the project-relative path on success.
   */
  render(input: { projectDirectory: string; target: string; signal: AbortSignal }): Promise<string>;
}
