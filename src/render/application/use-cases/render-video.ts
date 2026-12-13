import { defaultLoudnessPreset, type LoudnessPreset } from "../../../mix/index.js";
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
		loudnessPreset?: LoudnessPreset;
		reportProgress?: ReportRenderProgress;
	}) {
		const { projectDirectory, videoSlug, subtitles, loudnessPreset, reportProgress } = input;
		const fingerprint = await this.artifacts.fingerprint(projectDirectory, videoSlug);
		const video = await requireVideoComposition(this.prepareVideoCompositions, { projectDirectory, videoSlug, analyzeMusic: true });
		const configuredPreset = video.loudnessPreset ?? defaultLoudnessPreset;
		const effectivePreset = loudnessPreset ?? configuredPreset;
		const { sources, warnings: renderWarnings, ...output } = await this.renderer.render({
			projectDirectory,
			video: {
				...video,
				loudnessPreset: effectivePreset,
				...((subtitles === "burn" || subtitles === "both") && { burnSubtitles: true }),
			},
			writeSubtitles: subtitles === "srt" || subtitles === "both",
			reportProgress,
		});
		const matchesSettings = video.codec === "gif" || effectivePreset === configuredPreset;
		if (matchesSettings && fingerprint !== null && fingerprint === await this.artifacts.fingerprint(projectDirectory, videoSlug)) {
			// A receipt is optional for exports that cannot be fingerprinted or recorded.
			await this.artifacts.record(projectDirectory, output.path, fingerprint, sources).catch(() => undefined);
		}
		const warnings = [...(video.warnings ?? []), ...(renderWarnings ?? [])];
		return { ...output, ...(warnings.length > 0 && { warnings }) };
	}
}

export async function requireVideoComposition(
	prepare: PrepareVideoCompositionsUseCase["execute"],
	{ projectDirectory, videoSlug, includeScriptDiagnostic, analyzeMusic }: {
		projectDirectory: string;
		videoSlug: string;
		includeScriptDiagnostic?: boolean;
		analyzeMusic?: boolean;
	},
) {
	const { videos, errors } = await prepare({ projectDirectory, videoSlug, ...(analyzeMusic && { analyzeMusic }) });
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
