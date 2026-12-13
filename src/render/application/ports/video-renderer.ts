import type { BakedPhysicsAsset, BakeVideoTiming } from "../../../staging/index.js";
import type { VideoComposition } from "../use-cases/prepare-video-compositions.js";

export type StagePhysicsAssets = (
  projectDirectory: string,
  video: BakeVideoTiming,
  destination: string,
) => Promise<readonly BakedPhysicsAsset[]>;

export type ReportRenderProgress = (
	phase: "bundle" | "browser-download" | "render",
	fraction: number,
) => void;

export interface VideoRenderer {
	render(input: {
		projectDirectory: string;
		video: VideoComposition;
		reportProgress?: ReportRenderProgress;
	}): Promise<{ path: string; durationSeconds: number }>;
}

export class RenderError extends Error {
	constructor(
		readonly code: "not-found" | "forbidden" | "check-failed" | "internal"
			| "missing-bake" | "invalid-bake" | "oversized-bake" | "stale-bake",
		message: string,
	) {
		super(message);
	}
}
