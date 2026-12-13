import type { BakedPhysicsAsset, BakeVideoTiming } from "../../../staging/index.js";
import type { SceneMidpoint } from "../../domain/scene-midpoints.js";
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

export type SubtitleMode = "burn" | "srt" | "both";

export interface VideoRenderer {
	render(input: {
		projectDirectory: string;
		video: VideoComposition;
		writeSubtitles?: boolean;
		reportProgress?: ReportRenderProgress;
	}): Promise<{
		path: string;
		durationSeconds: number;
		subtitlesPath?: string;
		warnings?: readonly string[];
		sources: { paths: readonly string[]; readStartedAt: number };
	}>;
}

export interface VideoChecker {
	check(input: {
		projectDirectory: string;
		video: VideoComposition;
		midpoints: readonly SceneMidpoint[];
		reportProgress?: ReportRenderProgress;
	}): Promise<{
		stills: { sceneId: string; frame: number; path: string }[];
		contactSheet: string;
		loudnessLufs: number | null;
		truePeakDbtp: number | null;
	}>;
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
