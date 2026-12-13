import { z } from "zod";
import { CommandError } from "../../catalog/command.js";
import {
	RenderError,
	type ReportRenderProgress,
} from "../application/ports/video-renderer.js";
import { compositionIdPattern } from "../application/use-cases/prepare-video-compositions.js";
import type { RenderVideoUseCase } from "../application/use-cases/render-video.js";

const inputSchema = z.strictObject({
	videoSlug: z.string().max(255).regex(compositionIdPattern),
});
const outputSchema = z.strictObject({
	path: z.string(),
	durationSeconds: z.number().positive(),
});

export function renderCommand(renderVideo: RenderVideoUseCase) {
	return {
		name: "render" as const,
		description: "Render a video to MP4 or GIF",
		inputSchema,
		outputSchema,
		effects: ["runs-code", "write-project-files"] as const,
		cli: {
			positional: "videoSlug",
			usage: "render <video> [--json]",
			flags: {},
			json: true,
		},
		async run(
			input: unknown,
			context: {
				projectDirectory: string;
				reportProgress?: ReportRenderProgress;
			},
		) {
			const parsed = inputSchema.safeParse(input);
			if (!parsed.success) {
				throw new CommandError(
					"invalid-input",
					"Provide a video slug such as example or launch-demo.",
				);
			}
			try {
				return outputSchema.parse(
					await renderVideo.execute({ ...context, ...parsed.data }),
				);
			} catch (error) {
				if (error instanceof RenderError)
					throw new CommandError(error.code, error.message);
				throw new CommandError("internal", "Could not render the video.");
			}
		},
	};
}
