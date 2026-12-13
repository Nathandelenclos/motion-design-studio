import {
	RenderError,
	type ReportRenderProgress,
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
		reportProgress?: ReportRenderProgress;
	}) {
		const { projectDirectory, videoSlug, reportProgress } = input;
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

		return this.renderer.render({ projectDirectory, video, reportProgress });
	}
}
