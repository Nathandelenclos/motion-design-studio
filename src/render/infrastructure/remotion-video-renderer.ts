import {
	cp,
	link,
	lstat,
	mkdir,
	mkdtemp,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RenderMediaOptions } from "@remotion/renderer";
import {
	RenderError,
	type VideoRenderer,
} from "../application/ports/video-renderer.js";
import { createRemotionEntry } from "./remotion-entry.js";

export class RemotionVideoRenderer implements VideoRenderer {
	async render({
		projectDirectory,
		video,
		reportProgress,
	}: Parameters<VideoRenderer["render"]>[0]) {
		const root = await realpath(projectDirectory);
		const videoDirectory = join(root, "videos", video.id);
		const out = join(videoDirectory, "out");
		await assertLocalDirectory(videoDirectory);
		await mkdir(out).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "EEXIST") throw error;
		});
		await assertLocalDirectory(out);

		const work = await mkdtemp(join(out, ".render-"));
		try {
			const publicDir = join(work, "public");
			await mkdir(publicDir);
			for (const asset of [
				"assets",
				"library",
				`videos/${video.id}/audio`,
				`videos/${video.id}/physics`,
			]) {
				await stageAssets(root, asset, publicDir);
			}

			const entryPoint = join(work, "entry.jsx");
			await writeFile(entryPoint, await createRemotionEntry(root, video));
			const { bundle } = await import("@remotion/bundler");
			const { selectComposition, renderMedia } = await import(
				"@remotion/renderer"
			);
			const extension = video.codec === "gif" ? "gif" : "mp4";
			const outputLocation = join(work, `video.${extension}`);
			const gif =
				video.codec === "gif"
					? gifTiming(video.durationInFrames, video.fps)
					: undefined;

			reportProgress?.("bundle", 0);
			const serveUrl = await bundle({
				entryPoint,
				outDir: join(work, "bundle"),
				rootDir: root,
				publicDir,
				rspack: true,
				ignoreRegisterRootWarning: true,
				onProgress: (progress) => reportProgress?.("bundle", progress / 100),
				rspackOverride: (config) => {
					config.resolve ??= {};
					config.resolve.alias = {
						...config.resolve.alias,
						"motion-design-studio/runtime$": fileURLToPath(
							new URL("./runtime.mjs", import.meta.url),
						),
					};
					return config;
				},
			}).catch(() => {
				throw new RenderError(
					"check-failed",
					"Could not bundle the video scenes.",
				);
			});

			reportProgress?.("render", 0);
			try {
				const composition = await selectComposition({
					serveUrl,
					id: video.id,
					logLevel: "error",
				});
				await renderMedia({
					composition,
					serveUrl,
					codec: video.codec,
					outputLocation,
					logLevel: "error",
					...gif?.options,
					onProgress: ({ progress }) =>
						reportProgress?.("render", Math.min(progress, 0.99)),
				});
			} catch {
				throw new RenderError("check-failed", "Could not encode the video.");
			}
			await assertLocalDirectory(out);
			const file = await publishRender(
				outputLocation,
				out,
				video.id,
				extension,
			);
			reportProgress?.("render", 1);
			return {
				path: `videos/${video.id}/out/${file}`,
				durationSeconds:
					gif?.durationSeconds ?? video.durationInFrames / video.fps,
			};
		} finally {
			await rm(work, { recursive: true, force: true });
		}
	}
}

function gifTiming(frames: number, fps: number) {
	const everyNthFrame = Math.ceil(fps / 50);
	const duration = Math.max(2, Math.round((frames * 100) / fps));
	let end = Math.floor((frames - 1) / everyNthFrame) * everyNthFrame;
	// Keep the last frame visible for at least 2 cs so decoders do not replace its delay.
	if (duration - Math.round((end * 100) / fps) < 2) end -= everyNthFrame;
	const delay = duration - Math.round((end * 100) / fps);
	const options: Pick<
		RenderMediaOptions,
		"everyNthFrame" | "frameRange" | "ffmpegOverride"
	> = {
		everyNthFrame,
		frameRange: [0, end],
		ffmpegOverride: ({ type, args }) =>
			type === "stitcher"
				? [
						...args.slice(0, -1),
						"-final_delay",
						String(delay),
						...args.slice(-1),
					]
				: args,
	};
	return { options, durationSeconds: duration / 100 };
}

async function assertLocalDirectory(directory: string) {
	if (
		(await realpath(directory)) !== directory ||
		!(await lstat(directory)).isDirectory()
	) {
		throw new RenderError(
			"forbidden",
			"The video output must be a local directory.",
		);
	}
}

async function stageAssets(root: string, asset: string, publicDir: string) {
	const source = join(root, asset);
	const info = await lstat(source).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
	if (!info) return;
	if (!info.isDirectory())
		throw new RenderError(
			"forbidden",
			"Asset roots must be local directories.",
		);
	await cp(source, join(publicDir, asset), {
		recursive: true,
		async filter(path) {
			const entry = await lstat(path);
			if (entry.isFile() || entry.isDirectory()) return true;
			throw new RenderError(
				"forbidden",
				"Assets must be regular files or directories.",
			);
		},
	});
}

async function publishRender(
	source: string,
	directory: string,
	slug: string,
	extension: string,
) {
	for (let index = 1; ; index++) {
		const file = `${slug}${index === 1 ? "" : `-${index}`}.${extension}`;
		try {
			await link(source, join(directory, file));
			return file;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}
}
