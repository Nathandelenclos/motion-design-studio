import { AsyncLocalStorage } from "node:async_hooks";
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
import type { RenderInternals, RenderMediaOptions } from "@remotion/renderer";
import { defaultLoudnessPreset } from "../../mix/index.js";
import { musicFitFilePattern } from "../../music/index.js";
import {
	RenderError,
	type ReportRenderProgress,
	type StagePhysicsAssets,
	type VideoChecker,
	type VideoRenderer,
} from "../application/ports/video-renderer.js";
import { checkAudioBatchSeconds, checkAudioSampleRate, measureLoudness, writeContactSheet } from "./check-artifacts.js";
import { checkSceneSource } from "./check-scene-source.js";
import { normalizeRenderAudio } from "./normalize-render-audio.js";
import { publishFile } from "./publish-file.js";
import { createRemotionEntry, remotionSceneFiles } from "./remotion-entry.js";
import { openRenderNetwork, renderBundlePort } from "./render-network.js";
import type { RenderWorkerProgress } from "./render-worker-ipc.js";
import { toSubRip } from "./subrip.js";
import { renderAssetPaths, renderOutputName, renderReceiptDirectory, renderReceiptPath } from "../domain/render-fingerprint.js";

type Remotion = typeof import("@remotion/renderer");
type BrowserOptions = Pick<RenderMediaOptions,
	"logLevel" | "chromeMode" | "browserExecutable" | "chromiumOptions" | "port" | "cancelSignal" | "onBrowserDownload"
>;
type WorkerRender = { signal: AbortSignal; report: (progress: RenderWorkerProgress) => void };
const renderLogScope = new AsyncLocalStorage<boolean>();
const guardedLoggers = new WeakSet<typeof RenderInternals.Log>();

function renderWithoutRawErrors<T>(logger: typeof RenderInternals.Log, render: () => Promise<T>) {
	if (!guardedLoggers.has(logger)) {
		const logError = logger.error;
		// Chrome diagnostics can include full URLs even when onBrowserLog is set.
		logger.error = (...args) => {
			if (!renderLogScope.getStore()) return logError(...args);
		};
		guardedLoggers.add(logger);
	}
	return renderLogScope.run(true, render);
}

export class RemotionVideoRenderer implements VideoRenderer, VideoChecker {
	constructor(
		private readonly stagePhysics: StagePhysicsAssets,
		private readonly runtime = fileURLToPath(new URL("./runtime.mjs", import.meta.url)),
		private readonly browserExecutable?: string,
	) {}

	private async withRenderNetwork<T>(
		reportProgress: ReportRenderProgress | undefined,
		failureMessage: string,
		run: (remotion: Remotion, browserOptions: BrowserOptions, network: Awaited<ReturnType<typeof openRenderNetwork>>) => Promise<T>,
		worker?: WorkerRender,
	) {
		const remotion = await import("@remotion/renderer");
		return renderWithoutRawErrors(remotion.RenderInternals.Log, async () => {
			const port = await renderBundlePort();
			const { cancel, cancelSignal } = remotion.makeCancelSignal();
			const network = await openRenderNetwork(port, cancel);
			worker?.signal.addEventListener("abort", cancel, { once: true });
			const browserOptions: BrowserOptions = {
				logLevel: "error",
				chromeMode: "headless-shell",
				browserExecutable: this.browserExecutable,
				chromiumOptions: { flags: network.flags },
				port,
				cancelSignal,
				onBrowserDownload() {
					reportProgress?.("browser-download", 0);
					worker?.report({ phase: "browser-download", percentage: 0 });
					return { version: null, onProgress: ({ downloadedBytes, totalSizeInBytes }) => {
						if (totalSizeInBytes > 0) worker?.report({ phase: "browser-download", percentage: Math.min(100, 100 * downloadedBytes / totalSizeInBytes) });
					} };
				},
			};
			let result: T;
			try {
				try {
					worker?.signal.throwIfAborted();
					result = await run(remotion, browserOptions, network);
				} finally {
					worker?.signal.removeEventListener("abort", cancel);
					await network.close();
				}
			} catch (error) {
				if (network.error) throw network.error;
				if (worker) throw error;
				throw new RenderError("check-failed", failureMessage);
			}
			if (network.error) throw network.error;
			return result;
		});
	}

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
			const { exportPath, extension, loudnessWarning, sources, durationSeconds } =
				await this.stageRender({ projectDirectory: root, video, reportProgress }, work);
			await assertLocalDirectory(out);
			const subtitleSource = writeSubtitles ? join(work, "video.srt") : undefined;
			if (subtitleSource) await writeFile(subtitleSource, toSubRip(video.captions ?? []));
			const { file, subtitles } = await publishRender(exportPath, out, video.id, extension, subtitleSource);
			reportProgress?.("render", 1);
			return {
				path: `videos/${video.id}/out/${file}`,
				...(subtitles && { subtitlesPath: `videos/${video.id}/out/${subtitles}` }),
				...(loudnessWarning && { warnings: [loudnessWarning] }),
				sources,
				durationSeconds,
			};
		} finally {
			await rm(work, { recursive: true, force: true });
		}
	}

	async stageRender(
		{ projectDirectory: root, video, reportProgress }: Parameters<VideoRenderer["render"]>[0],
		work: string,
		worker?: WorkerRender,
	) {
		const progress: ReportRenderProgress | undefined = worker
			? (_phase, fraction) => worker.report({ phase: "bundling", percentage: Math.min(100, 100 * fraction) })
			: reportProgress;
		const readStartedAt = Date.now();
		let paths: string[] = [];
		const serveUrl = await this.prepareBundle(root, video, work, progress, (files) => {
			paths = Array.from(files, (file) => relative(root, file).split(sep).join("/")).filter((file) =>
				isAbsolute(file) === false && file !== ".." && !file.startsWith("../") &&
				!file.startsWith(`${relative(root, work).split(sep).join("/")}/`) &&
				!file.split("/").includes("node_modules"));
		});
		worker?.signal.throwIfAborted();
		const extension = video.codec === "gif" ? "gif" : "mp4";
		const outputLocation = join(work, `video.${extension}`);
		const mix = extension === "mp4" ? join(work, "mix.wav") : undefined;
		const exportPath = mix ? join(work, "normalized.mp4") : outputLocation;
		const gif =
			video.codec === "gif"
				? gifTiming(video.durationInFrames, video.fps)
				: undefined;
		reportProgress?.("render", 0);
		let totalFrames: number | undefined;
		await this.withRenderNetwork(reportProgress, "Could not encode the video.",
			async ({ selectComposition, renderMedia, ensureBrowser, openBrowser }, browserOptions, network) => {
				const status = worker && await ensureBrowser(browserOptions);
				if (status && !("path" in status)) throw new Error("No render browser available.");
				worker?.signal.throwIfAborted();
				const browser = status ? await openBrowser("chrome", { ...browserOptions, browserExecutable: status.path }) : undefined;
				const options = { ...browserOptions, ...(browser && { puppeteerInstance: browser }) };
				try {
					worker?.signal.throwIfAborted();
					const composition = await selectComposition({ serveUrl, id: video.id, ...options });
					if (network.error) throw network.error;
					worker?.signal.throwIfAborted();
					await renderMedia({
						composition,
						serveUrl,
						codec: video.codec,
						outputLocation,
						...options,
						...gif?.options,
						...(mix && {
							separateAudioTo: mix,
							audioCodec: "pcm-16" as const,
							ffmpegOverride: ({ type, args }) =>
								// Remotion selects Matroska for PCM, but the pre-stitcher writes only video.
								// Keep MP4 timing precision before copying the video packets.
								type === "pre-stitcher"
									? [...args.slice(0, -1), "-f", "mp4", ...args.slice(-1)]
									: args,
						}),
						onDownload: (source) => network.checkMedia(source),
						...(worker && { onStart: ({ frameCount }) => {
							totalFrames = frameCount;
							worker.report({ phase: "rendering", renderedFrames: 0, totalFrames });
						} }),
						onProgress: ({ progress, renderedFrames }) => {
							reportProgress?.("render", Math.min(progress, 0.99));
							if (!worker || totalFrames === undefined) return;
							worker.report(renderedFrames === totalFrames
								? { phase: "encoding", renderedFrames, totalFrames }
								: { phase: "rendering", renderedFrames, totalFrames, percentage: 100 * renderedFrames / totalFrames });
						},
					});
				} catch (error) {
					try {
						await browser?.close({ silent: true });
					} catch {
						// Preserve the render failure if browser cleanup also fails.
					}
					throw error;
				}
				await browser?.close({ silent: true });
			}, worker,
		);
		worker?.signal.throwIfAborted();
		worker?.report({ phase: "encoding", renderedFrames: totalFrames, totalFrames });
		let loudnessWarning: string | undefined;
		if (mix) {
			try {
				loudnessWarning = await normalizeRenderAudio(outputLocation, mix, exportPath, video.loudnessPreset ?? defaultLoudnessPreset);
			} catch {
				throw new RenderError("check-failed", "Could not normalize the final mix.");
			}
		}
		worker?.signal.throwIfAborted();
		return {
			exportPath, extension, loudnessWarning, sources: { paths, readStartedAt },
			durationSeconds: gif?.durationSeconds ?? video.durationInFrames / video.fps,
		};
	}

	async check({
		projectDirectory,
		video,
		midpoints,
		reportProgress,
	}: Parameters<VideoChecker["check"]>[0]) {
		const root = await realpath(projectDirectory);
		const videoDirectory = join(root, "videos", video.id);
		const out = join(videoDirectory, "out");
		await assertLocalDirectory(videoDirectory);
		const outEntry = await lstat(out).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
			return undefined;
		});
		if (outEntry) await assertLocalDirectory(out);
		for await (const { path, absolutePath } of remotionSceneFiles(
			root,
			video,
		)) {
			await checkSceneSource(absolutePath, path);
		}

		const work = await mkdtemp(join(videoDirectory, ".check-"));
		try {
			const serveUrl = await this.prepareBundle(
				root,
				video,
				work,
				reportProgress,
			);

			const directory = `check-${randomUUID()}`;
			const artifacts = join(work, "artifacts");
			const projectPath = `videos/${video.id}/out/${directory}`;
			const contactSheet = "contact-sheet.png";
			const stills = midpoints.map(({ sceneId, frame }, index) => ({
				sceneId,
				frame,
				path: `${projectPath}/scene-${index + 1}.png`,
			}));
			await mkdir(artifacts);
			reportProgress?.("render", 0);

			const measurements = await this.withRenderNetwork(reportProgress, "Could not render the check artifacts.",
				async ({ ensureBrowser, openBrowser, renderMedia, renderStill, selectComposition }, browserOptions, network) => {
					const status = await ensureBrowser(browserOptions);
					if (!("path" in status))
						throw new Error("No render browser available.");
					const browser = await openBrowser("chrome", {
						...browserOptions,
						browserExecutable: status.path,
					});
					try {
						const options = {
							serveUrl,
							puppeteerInstance: browser,
							...browserOptions,
						};
						const composition = await selectComposition({
							id: video.id,
							...options,
						});
						if (network.error) throw network.error;

						async function* stillFiles() {
							for (const [index, { frame }] of midpoints.entries()) {
								const output = join(artifacts, `scene-${index + 1}.png`);
								await renderStill({
									composition,
									frame,
									output,
									imageFormat: "png",
									...options,
								});
								yield output;
							}
						}

						async function* audioChunks() {
							const audio = join(work, "mix.wav");
							const batchSize = composition.fps * checkAudioBatchSeconds;
							for (
								let first = 0;
								first < composition.durationInFrames;
								first += batchSize
							) {
								const end = Math.min(
									first + batchSize,
									composition.durationInFrames,
								);
								try {
									await renderMedia({
										...options,
										composition,
										codec: "wav",
										enforceAudioTrack: true,
										outputLocation: audio,
										sampleRate: checkAudioSampleRate,
										frameRange: [first, end - 1],
										concurrency: 1,
										onDownload: (source) => network.checkMedia(source),
										onProgress: ({ progress }) =>
											reportProgress?.(
												"render",
												Math.min(
													0.99,
													(first + progress * (end - first)) /
														composition.durationInFrames,
												),
											),
									});
									yield audio;
								} finally {
									await rm(audio, { force: true });
								}
							}
						}

						await writeContactSheet(
							stillFiles(),
							midpoints.length,
							join(artifacts, contactSheet),
							work,
							video.format,
						);
						return await measureLoudness(audioChunks());
					} finally {
						await browser.close({ silent: true });
					}
				},
			);

			await mkdir(out).catch((error: NodeJS.ErrnoException) => {
				if (error.code !== "EEXIST") throw error;
			});
			await assertLocalDirectory(out);
			await rename(artifacts, join(out, directory));
			reportProgress?.("render", 1);
			return {
				stills,
				contactSheet: `${projectPath}/${contactSheet}`,
				...measurements,
			};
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
	) {
		const root = await realpath(projectDirectory);
		const publicDir = join(work, "public");
		await mkdir(publicDir);
		const fitFiles = new Set(video.musicBeds?.map(({ file }) => file));
		for (const asset of renderAssetPaths(video.id)) {
			await stageAssets(root, asset, publicDir, fitFiles);
		}

		const entryPoint = join(work, "entry.jsx");
		const physicsBakes = await this.stagePhysics(root, video, publicDir);
		await writeFile(entryPoint, await createRemotionEntry(root, video, physicsBakes));
		const { bundle } = await import("@remotion/bundler");
		reportProgress?.("bundle", 0);
		let compilationError: string | undefined;
		let refusedImport = false;
		const importRefusal = "Scene imports must resolve to project files or installed dependencies.";
		const bundlerPath = await realpath(fileURLToPath(import.meta.resolve("@remotion/bundler")));
		// pnpm places the bundler and its dependency tree under the outer node_modules.
		const dependencies = join(bundlerPath.split(`${sep}node_modules${sep}`, 1)[0], "node_modules");
		const assertRenderImport = async (resource: unknown) => {
			if (typeof resource === "string") {
				if (resource.startsWith("data:")) return;
				const [path] = resource.split(/[?#]/, 1);
				const file = isAbsolute(path) ? await realpath(path).catch(() => undefined) : undefined;
				if (file && (isWithin(root, file) || isWithin(dependencies, file) || file === entryPoint || file === this.runtime)) return;
			}
			refusedImport = true;
			throw new Error(importRefusal);
		};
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
				}, {
					apply(compiler: ReturnType<typeof BundlerInternals.createRspackCompiler>) {
						const name = "MotionDesignStudioImportBoundary";
						compiler.hooks.normalModuleFactory.tap(name, (factory) => {
							factory.hooks.afterResolve.tapPromise(name, async ({ createData }) => {
								if (createData) await assertRenderImport(createData.resource);
							});
						});
						compiler.hooks.contextModuleFactory.tap(name, (factory) => {
							factory.hooks.afterResolve.tapPromise(name, async (data) => {
								if (data) await assertRenderImport(data.resource);
							});
						});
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
				refusedImport ? importRefusal : compilationError ?? "Could not bundle the video scenes.",
			);
		});

	}
}

function isWithin(directory: string, file: string) {
	const path = relative(directory, file);
	return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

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

async function stageAssets(root: string, asset: string, publicDir: string, fitFiles: ReadonlySet<string>) {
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
			const projectPath = relative(root, path).split(sep).join("/");
			if (musicFitFilePattern.test(projectPath) && !fitFiles.has(projectPath)) return false;
			const entry = await lstat(path);
			const [folder, collection] = relative(root, path).split(sep);
			const soundEffect = folder.toLowerCase() === "library" && collection?.toLowerCase() === "sfx";
			if (entry.isDirectory() || (entry.isFile() && (!soundEffect || entry.nlink === 1))) return true;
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
