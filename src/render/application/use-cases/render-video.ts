import {
	RenderError,
	type ReportRenderProgress,
	type SubtitleMode,
	type VideoRenderer,
} from "../ports/video-renderer.js";
import type { PrepareVideoCompositionsUseCase } from "./prepare-video-compositions.js";
import type { RenderArtifacts } from "../ports/render-artifacts.js";

export class RenderVideoUseCase {
	constructor(
		private readonly prepareVideoCompositions: PrepareVideoCompositionsUseCase["execute"],
		private readonly renderer: VideoRenderer,
		private readonly artifacts: Pick<RenderArtifacts, "fingerprint" | "record">,
	) {}

	async execute(input: {
		projectDirectory: string;
		videoSlug: string;
		subtitles?: SubtitleMode;
		reportProgress?: ReportRenderProgress;
	}) {
		const { projectDirectory, videoSlug, subtitles, reportProgress } = input;
		const fingerprint = await this.artifacts.fingerprint(projectDirectory, videoSlug);
		const { videos, errors } = await this.prepareVideoCompositions({
			projectDirectory,
			videoSlug,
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

		const { sources, ...output } = await this.renderer.render({
			projectDirectory,
			video: subtitles === "burn" || subtitles === "both"
				? { ...video, burnSubtitles: true }
				: video,
			writeSubtitles: subtitles === "srt" || subtitles === "both",
			reportProgress,
		});
		if (fingerprint !== null && fingerprint === await this.artifacts.fingerprint(projectDirectory, videoSlug)) {
			// A receipt is optional for exports that cannot be fingerprinted or recorded.
			await this.artifacts.record(projectDirectory, output.path, fingerprint, sources).catch(() => undefined);
		}
		return { ...output, ...(video.warnings && { warnings: [...video.warnings] }) };
	}
}
