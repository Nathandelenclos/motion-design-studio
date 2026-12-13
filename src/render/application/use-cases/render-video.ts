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
		const video = await requireVideoComposition(this.prepareVideoCompositions, { projectDirectory, videoSlug });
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

export async function requireVideoComposition(
	prepare: PrepareVideoCompositionsUseCase["execute"],
	{ projectDirectory, videoSlug, includeScriptDiagnostic }: {
		projectDirectory: string;
		videoSlug: string;
		includeScriptDiagnostic?: boolean;
	},
) {
	const { videos, errors } = await prepare({ projectDirectory, videoSlug });
	const video = videos.find(({ id }) => id === videoSlug);
	if (video) return video;
	const videoPrefix = `videos/${videoSlug}/`;
	const error = errors.find(({ path }) => path === "videos" || path.startsWith(videoPrefix));
	if (error) {
		const summary = `Could not prepare ${error.path} (${error.code}).`;
		const detail = includeScriptDiagnostic && error.code === "invalid-video-script"
			? error.message
			: undefined;
		throw new RenderError("check-failed", detail ? `${summary} ${detail}` : summary);
	}
	throw new RenderError("not-found", "Video not found.");
}
