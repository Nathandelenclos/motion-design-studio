import type { VideoComposition } from "../use-cases/prepare-video-compositions.js";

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
		readonly code: "not-found" | "forbidden" | "check-failed" | "internal",
		message: string,
	) {
		super(message);
	}
}
