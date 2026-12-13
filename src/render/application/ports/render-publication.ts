import type { VideoRenderer } from "./video-renderer.js";

export type RenderTargetExpectation = Readonly<{
  path: string;
  revision: string | null;
  parents: readonly (string | null)[];
}>;

export type RenderPublicationExpectation = Readonly<{
  videoSlug: string;
  media: RenderTargetExpectation;
  receipt: RenderTargetExpectation;
}>;

export type StagedRender = Readonly<{
  path: string;
  fingerprint: string | null;
  sources: Awaited<ReturnType<VideoRenderer["render"]>>["sources"];
}>;

export type RenderPublicationResult =
  | Readonly<{ status: "published"; output: string }>
  | Readonly<{ status: "cleanup-uncertain"; output: string | null }>;

export interface RenderPublication {
  prepare(projectDirectory: string, videoSlug: string): Promise<RenderPublicationExpectation>;
  /** Called by the parent only after verifying the staged file and entering publication. */
  publish(projectDirectory: string, expected: RenderPublicationExpectation, staged: StagedRender): Promise<RenderPublicationResult>;
}
