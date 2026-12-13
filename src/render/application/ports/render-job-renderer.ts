export interface RenderJobRenderer {
  /** Stop on abort and settle after cleanup. Return the project-relative media path on success. */
  render(input: { projectDirectory: string; target: string; signal: AbortSignal }): Promise<string>;
}
