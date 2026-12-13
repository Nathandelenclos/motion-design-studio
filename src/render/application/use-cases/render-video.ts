import {
	RenderError,
	type ReportRenderProgress,
	type SubtitleMode,
	type VideoRenderer,
} from "../ports/video-renderer.js";
import type { PrepareVideoCompositionsUseCase } from "./prepare-video-compositions.js";

export class RenderVideoUseCase {
	constructor(
		private readonly prepareVideoCompositions: PrepareVideoCompositionsUseCase["execute"],
		private readonly renderer: VideoRenderer,
	) {}

	async execute(input: {
		projectDirectory: string;
		videoSlug: string;
		subtitles?: SubtitleMode;
		reportProgress?: ReportRenderProgress;
	}) {
		const { projectDirectory, videoSlug, subtitles, reportProgress } = input;
		const { videos, errors } = await this.prepareVideoCompositions({
			projectDirectory,
		});
		const video = videos.find(({ id }) => id === videoSlug);
		if (!video) {
			const videoPrefix = `videos/${videoSlug}/`;
			const error = errors.find(
				({ path }) => path === "videos" || path.startsWith(videoPrefix),
			);
			if (error) {
				throw new RenderError(
					"check-failed",
					`Could not prepare ${error.path} (${error.code}).`,
				);
			}
			throw new RenderError("not-found", "Video not found.");
		}

		const result = await this.renderer.render({
			projectDirectory,
			video: subtitles === "burn" || subtitles === "both"
				? { ...video, burnSubtitles: true }
				: video,
			writeSubtitles: subtitles === "srt" || subtitles === "both",
			reportProgress,
		});
		return { ...result, ...(video.warnings && { warnings: [...video.warnings] }) };
	}
}
