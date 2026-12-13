import type { VideoRenderer } from "./video-renderer.js";

export interface RenderArtifacts {
  fingerprint(projectDirectory: string, videoSlug: string): Promise<string | null>;
  record(
    projectDirectory: string,
    output: string,
    fingerprint: string,
    sources: Awaited<ReturnType<VideoRenderer["render"]>>["sources"],
  ): Promise<void>;
  find(projectDirectory: string, videoSlug: string, extension: "mp4" | "gif"): Promise<{
    verified: boolean;
    matches: boolean;
  } | undefined>;
  hasFile(projectDirectory: string, path: string): Promise<boolean>;
}
