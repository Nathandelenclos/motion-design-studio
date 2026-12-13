import { randomUUID } from "node:crypto";
import {
	cp,
	lstat,
	mkdir,
	mkdtemp,
	realpath,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import type { BundlerInternals } from "@remotion/bundler";
import type { RenderMediaOptions } from "@remotion/renderer";
import {
	RenderError,
	type StagePhysicsAssets,
	type VideoChecker,
	type VideoRenderer,
} from "../application/ports/video-renderer.js";
import { measureLoudness, writeContactSheet } from "./check-artifacts.js";
import { checkSceneSource } from "./check-scene-source.js";
import { createRemotionEntry } from "./remotion-entry.js";
import { publishFile } from "./publish-file.js";
import { toSubRip } from "./subrip.js";
import { renderAssetPaths, renderOutputName, renderReceiptDirectory, renderReceiptPath } from "../domain/render-fingerprint.js";

export class RemotionVideoRenderer implements VideoRenderer, VideoChecker {
	constructor(
		private readonly stagePhysics: StagePhysicsAssets,
		private readonly runtime = fileURLToPath(new URL("./runtime.mjs", import.meta.url)),
	) {}

	async render({
		projectDirectory,
		video,
		writeSubtitles,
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
			const readStartedAt = Date.now();
			let paths: string[] = [];
			const serveUrl = await this.prepareBundle(root, video, work, reportProgress, (files) => {
				paths = Array.from(files, (file) => relative(root, file).split(sep).join("/")).filter((file) =>
					isAbsolute(file) === false && file !== ".." && !file.startsWith("../") &&
					!file.startsWith(`${relative(root, work).split(sep).join("/")}/`) &&
					!file.split("/").includes("node_modules"));
			});
			const { selectComposition, renderMedia } = await import(
				"@remotion/renderer"
			);
			const extension = video.codec === "gif" ? "gif" : "mp4";
			const outputLocation = join(work, `video.${extension}`);
			const gif =
				video.codec === "gif"
					? gifTiming(video.durationInFrames, video.fps)
					: undefined;


			reportProgress?.("render", 0);
			const browserOptions = {
				logLevel: "error",
				onBrowserDownload() {
					reportProgress?.("browser-download", 0);
					return { version: null, onProgress: () => {} };
				},
			} as const;
			try {
				const composition = await selectComposition({
					serveUrl,
					id: video.id,
					...browserOptions,
				});
				await renderMedia({
					composition,
					serveUrl,
					codec: video.codec,
					outputLocation,
					...browserOptions,
					...gif?.options,
					onProgress: ({ progress }) =>
						reportProgress?.("render", Math.min(progress, 0.99)),
				});
			} catch {
				throw new RenderError("check-failed", "Could not encode the video.");
			}
			await assertLocalDirectory(out);
			const subtitleSource = writeSubtitles ? join(work, "video.srt") : undefined;
			if (subtitleSource) await writeFile(subtitleSource, toSubRip(video.captions ?? []));
			const { file, subtitles } = await publishRender(outputLocation, out, video.id, extension, subtitleSource);
			reportProgress?.("render", 1);
			return {
				path: `videos/${video.id}/out/${file}`,
				...(subtitles && { subtitlesPath: `videos/${video.id}/out/${subtitles}` }),
				sources: { paths, readStartedAt },
				durationSeconds:
					gif?.durationSeconds ?? video.durationInFrames / video.fps,
			};
		} finally {
			await rm(work, { recursive: true, force: true });
		}
	}

	async check(input: Parameters<VideoChecker["check"]>[0]) {
		const { video, reportProgress } = input;
		return this.withVideoBundle(input, async ({ work, out, serveUrl, browserOptions }) => {
			const { ensureBrowser, openBrowser, renderMedia, renderStill, selectComposition } = await import("@remotion/renderer");
			const directory = `check-${randomUUID()}`;
			const artifacts = join(work, "artifacts");
			const projectPath = `videos/${video.id}/out/${directory}`;
			const contactSheet = "contact-sheet.png";
			const stills = video.scenes.map(({ id, from, durationInFrames }, index) => ({
				sceneId: id,
				frame: from + Math.floor(durationInFrames / 2),
				file: `scene-${index + 1}.png`,
			}));
			await mkdir(artifacts);
			let loudnessLufs: number | null;
			try {
				const status = await ensureBrowser(browserOptions);
				if (!("path" in status)) throw new Error("No render browser available.");
				const browser = await openBrowser("chrome", { browserExecutable: status.path, logLevel: "error" });
				try {
					const options = { serveUrl, puppeteerInstance: browser, ...browserOptions };
					const composition = await selectComposition({ id: video.id, ...options });
					for (const { frame, file } of stills) {
						await renderStill({ composition, frame, output: join(artifacts, file), imageFormat: "png", ...options });
					}
					const audio = join(work, "mix.wav");
					await renderMedia({
						composition,
						codec: "wav",
						enforceAudioTrack: true,
						outputLocation: audio,
						concurrency: 1,
						onProgress: ({ progress }) => reportProgress?.("render", Math.min(progress, 0.99)),
						...options,
					});
					loudnessLufs = await measureLoudness(audio);
				} finally {
					await browser.close({ silent: true });
				}
				await writeContactSheet(stills.map(({ file }) => join(artifacts, file)), join(artifacts, contactSheet), work, video.format);
			} catch {
				throw new RenderError("check-failed", "Could not render the check artifacts.");
			}
			await assertLocalDirectory(out);
			await rename(artifacts, join(out, directory));
			reportProgress?.("render", 1);
			return {
				stills: stills.map(({ sceneId, frame, file }) => ({ sceneId, frame, path: `${projectPath}/${file}` })),
				contactSheet: `${projectPath}/${contactSheet}`,
				loudnessLufs,
			};
		}, checkSceneSource);
	}

	private async withVideoBundle<Result>(
		{ projectDirectory, video, reportProgress }: Parameters<VideoRenderer["render"]>[0],
		run: (bundle: VideoBundle) => Promise<Result>,
		checkScene?: Parameters<typeof createRemotionEntry>[3],
	) {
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
			const serveUrl = await this.prepareBundle(root, video, work, reportProgress, undefined, checkScene);
			reportProgress?.("render", 0);
			const browserOptions = {
				logLevel: "error",
				onBrowserDownload() {
					reportProgress?.("browser-download", 0);
					return { version: null, onProgress: () => {} };
				},
			} as const;
			return await run({ work, out, serveUrl, browserOptions });
		} finally {
			await rm(work, { recursive: true, force: true });
		}
	}

	async prepareBundle(
		projectDirectory: string,
		video: Parameters<VideoRenderer["render"]>[0]["video"],
		work: string,
		reportProgress?: Parameters<VideoRenderer["render"]>[0]["reportProgress"],
		reportFiles?: (files: Iterable<string>) => void,
		checkScene?: Parameters<typeof createRemotionEntry>[3],
	) {
		const root = await realpath(projectDirectory);
		const publicDir = join(work, "public");
		await mkdir(publicDir);
		for (const asset of renderAssetPaths(video.id)) {
			await stageAssets(root, asset, publicDir);
		}

		const entryPoint = join(work, "entry.jsx");
		const physicsBakes = await this.stagePhysics(root, video, publicDir);
		await writeFile(entryPoint, await createRemotionEntry(root, video, physicsBakes, checkScene));
		const { bundle } = await import("@remotion/bundler");
		reportProgress?.("bundle", 0);
		let compilationError: string | undefined;
		return bundle({
			entryPoint,
			outDir: join(work, "bundle"),
			rootDir: root,
			publicDir,
			rspack: true,
			// Each render generates a fresh entry point.
			enableCaching: false,
			ignoreRegisterRootWarning: true,
			onProgress: (progress) => reportProgress?.("bundle", progress / 100),
			rspackOverride: (config) => {
				config.plugins ??= [];
				config.plugins.push({
					apply(
						compiler: ReturnType<
							typeof BundlerInternals.createRspackCompiler
						>,
					) {
						compiler.hooks.done.tap(
							"MotionDesignStudioDiagnostics",
							(stats) => {
								reportFiles?.(stats.compilation?.fileDependencies ?? []);
								const error = stats.toJson({ all: false, errors: true })
									.errors?.[0];
								if (error)
									compilationError = describeCompilationError(
										root,
										compiler.context,
										error,
									);
							},
						);
					},
				});
				config.resolve ??= {};
				config.resolve.alias = {
					...config.resolve.alias,
					"motion-design-studio/runtime$": this.runtime,
				};
				return config;
			},
		}).catch(() => {
			throw new RenderError(
				"check-failed",
				compilationError ?? "Could not bundle the video scenes.",
			);
		});

	}
}

type VideoBundle = {
	work: string;
	out: string;
	serveUrl: string;
	browserOptions: Pick<RenderMediaOptions, "logLevel" | "onBrowserDownload">;
};

function describeCompilationError(
	root: string,
	context: string,
	error: { moduleName?: string; loc?: string; message: string },
) {
	const file = relative(root, resolve(context, error.moduleName ?? ""));
	const message = stripVTControlCharacters(error.message);
	const missingImport = message.includes("Module not found:");
	const reason = message.includes("Syntax Error:")
		? "Syntax error in the scene source."
		: missingImport
			? "A module import could not be resolved."
			: "The source could not be compiled.";
	if (
		isAbsolute(file) ||
		file.startsWith(`..${sep}`) ||
		!/^[\p{L}\p{N}._ /\\-]{1,255}$/u.test(file) ||
		file === ".."
	) {
		return `Could not bundle the video scenes. ${reason}`;
	}
	// The resolver's locations refer to transpiled code.
	const line = missingImport
		? undefined
		: (error.loc?.match(/^[1-9]\d{0,8}/)?.[0] ??
			message.match(
				/^[│ ]*╭─\[(?:[^\n\]]+:)?([1-9]\d{0,8}):\d{1,9}\]/mu,
			)?.[1] ??
			message.match(/^[│ ]*([1-9]\d{0,8}) *│[^\n]*\n[│ ]*·/mu)?.[1]);
	const location = file.split(sep).join("/");
	return `Could not compile ${location}${line ? `:${line}` : ""}. ${reason}`;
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
	subtitleSource?: string,
) {
	const receipts = join(dirname(directory), renderReceiptDirectory);
	if (await lstat(receipts).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
		return undefined;
	})) await assertLocalDirectory(receipts);
	for (let index = 1; ; index++) {
		const file = renderOutputName(slug, index, extension);
		// A checkout may have the tracked receipt without its ignored media.
		const receipt = join(dirname(directory), renderReceiptPath(file));
		if (await lstat(receipt).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
			return undefined;
		})) continue;
		const destination = join(directory, file);
		try {
			await publishFile(source, destination);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
			throw error;
		}
		if (!subtitleSource) return { file };

		const subtitles = renderOutputName(slug, index, "srt");
		try {
			await publishFile(subtitleSource, join(directory, subtitles));
			return { file, subtitles };
		} catch (error) {
			await rm(destination);
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}
}
