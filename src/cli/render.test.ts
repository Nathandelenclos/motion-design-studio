import {
	cp,
	link,
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	readdir,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { type BundlerInternals, bundle } from "@remotion/bundler";
import { ensureBrowser, openBrowser, renderMedia, selectComposition } from "@remotion/renderer";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { JsxEmit, ModuleKind, transpileModule } from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, composeVideoRenderer, prepareVideoCompositions } from "../catalog/compose.js";
import { runCli } from "./run.js";

const normalizeRenderAudio = vi.hoisted(() =>
	vi.fn<(video: string, mix: string, output: string, preset: string) => Promise<string | undefined>>(),
);
vi.mock("@remotion/bundler", () => ({ bundle: vi.fn() }));
vi.mock("../render/infrastructure/normalize-render-audio.js", () => ({
	normalizeRenderAudio,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs/promises")>();
	return { ...fs, link: vi.fn(fs.link) };
});
vi.mock("@remotion/renderer", async (importOriginal) => ({
	...await importOriginal<typeof import("@remotion/renderer")>(),
	ensureBrowser: vi.fn(),
	openBrowser: vi.fn(),
	renderMedia: vi.fn(),
	selectComposition: vi.fn(),
}));

const output = { log: vi.fn(), error: vi.fn() };
let temporary: string;
let project: string;
let directory: string;

beforeEach(async () => {
	vi.resetAllMocks();
	temporary = await mkdtemp(join(tmpdir(), "mds-render-"));
	project = join(temporary, "project");
	directory = join(project, "videos", "example");
	expect(await runCli(["init", project, "--no-install"], output)).toBe(0);
	output.log.mockClear();
	const scriptPath = join(directory, "script.json");
	const script = JSON.parse(await readFile(scriptPath, "utf8"));
	script.scenes = script.scenes.slice(0, 1);
	await writeFile(scriptPath, JSON.stringify(script));
	const videoPath = join(directory, "video.json");
	const video = JSON.parse(await readFile(videoPath, "utf8"));
	delete video.musicBeds;
	await writeFile(videoPath, JSON.stringify(video));
	vi.mocked(bundle).mockResolvedValue("bundle");
	normalizeRenderAudio.mockImplementation(async (source, _mix, output) => {
		await cp(source, output);
		return undefined;
	});
	vi.mocked(selectComposition).mockResolvedValue({
		id: "example",
		width: 1920,
		height: 1080,
		fps: 30,
		durationInFrames: 90,
		props: {},
		defaultProps: {},
		defaultCodec: null,
		defaultOutName: null,
		defaultVideoImageFormat: null,
		defaultPixelFormat: null,
		defaultProResProfile: null,
		defaultSampleRate: null,
	});
	vi.mocked(renderMedia).mockImplementation(
		async ({ onProgress, outputLocation }) => {
			onProgress?.({
				progress: 0.5,
				renderedFrames: 45,
				encodedFrames: 0,
				encodedDoneIn: null,
				renderedDoneIn: null,
				renderEstimatedTime: 50,
				stitchStage: "encoding",
			});
			await writeFile(String(outputLocation), "rendered video");
			return { buffer: null, slowestFrames: [], contentType: "video/mp4" };
		},
	);
});

afterEach(async () => {
	await rm(temporary, { recursive: true, force: true });
});

async function bakeFixture() {
	const physics = "videos/example/physics";
	await writeFile(join(project, physics, "main.json"), JSON.stringify({
		source: "scene.mjs", seed: 1, fps: 30, stepsPerFrame: 1, frameCount: 90,
	}));
	await writeFile(join(project, physics, "scene.mjs"), `export default () => ({
		gravity: [0, -9.81, 0], bodies: [{ type: "dynamic", position: [0, 0, 0], collider: { type: "sphere", radius: 1 } }]
	});`);
	expect(await runCli(["bake", "example"], output, project)).toBe(0);
	return physics;
}

async function renderStatus(root = project) {
	return (await commands.status.run({ videoSlug: "example" }, { projectRoot: root }))
		.steps.find(({ step }) => step === "render");
}

describe("render command", () => {
	it("keeps the MP4 video time base while capturing a separate PCM mix", async () => {
		expect(await runCli(["render", "example"], output, project)).toBe(0);
		const options = vi.mocked(renderMedia).mock.lastCall?.[0];
		expect(options).toMatchObject({
			separateAudioTo: expect.stringMatching(/mix\.wav$/),
			audioCodec: "pcm-16",
		});
		expect(options?.ffmpegOverride?.({ type: "pre-stitcher", args: ["pre-encode.mkv"] }))
			.toEqual(["-f", "mp4", "pre-encode.mkv"]);
		expect(options?.ffmpegOverride?.({ type: "stitcher", args: ["video.mp4"] }))
			.toEqual(["video.mp4"]);
	});

	it("reports peak-limited loudness in the render output", async () => {
		const warning = "Loudness reached -19.74 LUFS instead of -14 LUFS because gain was limited by the -1 dBTP true peak ceiling.";
		normalizeRenderAudio.mockImplementationOnce(async (source, _mix, file) => {
			await cp(source, file);
			return warning;
		});

		expect(await runCli(["render", "example", "--json"], output, project)).toBe(0);
		expect(output.error).toHaveBeenCalledWith(warning);
		expect(JSON.parse(output.log.mock.lastCall?.[0]).warnings).toEqual([warning]);
	});

	it("uses YouTube for a video without a saved preset", async () => {
		expect(await runCli(["render", "example"], output, project)).toBe(0);
		expect(normalizeRenderAudio).toHaveBeenLastCalledWith(
			expect.any(String), expect.any(String), expect.any(String), "youtube",
		);
		expect(await renderStatus()).toMatchObject({ state: "fresh" });
	});

	it("makes an export stale after changing the video preset", async () => {
		expect(await runCli(["render", "example"], output, project)).toBe(0);
		const file = join(directory, "video.json");
		const video = JSON.parse(await readFile(file, "utf8"));
		video.render.loudnessPreset = "ebu-r128";
		await writeFile(file, JSON.stringify(video));
		expect(await renderStatus()).toMatchObject({ state: "stale" });
		expect(await runCli(["render", "example"], output, project)).toBe(0);
		expect(normalizeRenderAudio).toHaveBeenLastCalledWith(
			expect.any(String), expect.any(String), expect.any(String), "ebu-r128",
		);
		expect(await renderStatus()).toMatchObject({ state: "fresh" });
	});

	it("uses a command override only for its export", async () => {
		let entry = "";
		vi.mocked(bundle).mockImplementationOnce(async (...[options]) => {
			entry = await readFile(typeof options === "string" ? options : options.entryPoint, "utf8");
			return "bundle";
		});
		expect(await runCli(["render", "example", "--loudness-preset", "podcast"], output, project)).toBe(0);
		expect(normalizeRenderAudio).toHaveBeenLastCalledWith(
			expect.any(String), expect.any(String), expect.any(String), "podcast",
		);
		expect(entry).not.toContain("loudnessPreset");
		expect(await renderStatus()).toMatchObject({ state: "stale" });
	});

	it("rejects unknown presets from either the command or the video settings", async () => {
		expect(await runCli(["render", "example", "--loudness-preset", "-bogus"], output, project)).toBe(2);
		const file = join(directory, "video.json");
		const video = JSON.parse(await readFile(file, "utf8"));
		video.render.loudnessPreset = "bogus";
		await writeFile(file, JSON.stringify(video));
		expect(await runCli(["render", "example"], output, project)).not.toBe(0);
		expect(bundle).not.toHaveBeenCalled();
	});

	it("verifies the export fingerprint in a copied project", async () => {
		expect(await runCli(["render", "example"], output, project)).toBe(0);
		const checkout = join(temporary, "checkout");
		await cp(project, checkout, { recursive: true });
		expect(await renderStatus(checkout)).toMatchObject({ state: "fresh", nextCommand: null });
	});

	it("invalidates an export when an imported shared component changes", async () => {
		const shared = join(project, "shared.tsx");
		await writeFile(shared, "export const title = 'Before';");
		const dependency = await realpath(shared);
		vi.mocked(bundle).mockImplementationOnce(async (...[options]) => {
			if (typeof options === "string") throw new Error("Expected bundle options");
			const config = await options.rspackOverride?.({});
			const [diagnostics] = config?.plugins ?? [];
			if (!diagnostics || typeof diagnostics !== "object" || !("apply" in diagnostics)) {
				throw new Error("Missing the diagnostics plugin");
			}
			const compiler = { hooks: { done: { tap: (_name: string, callback: (stats: unknown) => void) =>
				callback({ compilation: { fileDependencies: new Set([dependency]) }, toJson: () => ({}) }) } } };
			diagnostics.apply(compiler as unknown as ReturnType<typeof BundlerInternals.createRspackCompiler>);
			return "bundle";
		});
		expect(await runCli(["render", "example"], output, project)).toBe(0);
		expect(await renderStatus()).toMatchObject({ state: "fresh" });
		await writeFile(shared, "export const title = 'After';");
		expect(await renderStatus()).toMatchObject({ state: "stale", nextCommand: ["render", "example"] });
	});

	it("finds a fresh export even when a higher-numbered export remains on disk", async () => {
		await writeFile(join(directory, "out/example-2.mp4"), "legacy export");
		expect(await runCli(["render", "example"], output, project)).toBe(0);
		expect(await renderStatus()).toMatchObject({ state: "fresh" });
	});

	it("reserves the output name from a committed receipt when the media is missing", async () => {
		const receipts = join(directory, "render-receipts");
		await mkdir(receipts);
		const existing = join(receipts, "example.mp4.json");
		await writeFile(existing, "committed receipt");
		expect(await runCli(["render", "example", "--json"], output, project)).toBe(0);
		expect(JSON.parse(output.log.mock.lastCall?.[0])).toMatchObject({
			path: "videos/example/out/example-2.mp4",
		});
		expect(await readFile(existing, "utf8")).toBe("committed receipt");
		expect(await renderStatus()).toMatchObject({ state: "fresh" });
	});

	it("does not suggest a script command for a video slug it would reject", async () => {
		await mkdir(join(project, "videos/DemoUpper"));
		const status = await commands.status.run({ videoSlug: "DemoUpper" }, { projectRoot: project });
		expect(status.steps.find(({ step }) => step === "script")).toMatchObject({
			state: "missing", nextCommand: null,
		});
	});

	it("invalidates an export when the media bytes are replaced", async () => {
		expect(await runCli(["render", "example"], output, project)).toBe(0);
		await writeFile(join(directory, "out/example.mp4"), "replaced video");
		expect(await renderStatus()).toMatchObject({ state: "stale" });
	});

	it("prints status without executing or publishing a render", async () => {
		await writeFile(join(directory, "out/example.mp4"), "legacy export");
		const files = await readdir(directory);
		expect(await runCli(["status", "example"], output, project)).toBe(0);
		expect(output.log.mock.lastCall?.[0]).toContain("render: stale. The export has no verified input fingerprint.");
		expect(await runCli(["status", "example", "--json"], output, project)).toBe(0);
		expect(JSON.parse(output.log.mock.lastCall?.[0])).toMatchObject({
			videoSlug: "example",
			steps: expect.arrayContaining([expect.objectContaining({ step: "render", state: "stale" })]),
		});
		expect(await readdir(directory)).toEqual(files);
		expect(bundle).not.toHaveBeenCalled();
	});

	it("uses composition's music checks to report a missing track and unavailable ducking", async () => {
		const path = join(directory, "video.json");
		const video = JSON.parse(await readFile(path, "utf8"));
		video.musicBeds = [{
			trackId: "studio-loop", startSeconds: 0, endSeconds: 2, volume: 0.3,
		}];
		await writeFile(path, JSON.stringify(video));
		const mixStatus = async () => (await commands.status.run({ videoSlug: "example" }, { projectRoot: project }))
			.steps.filter(({ step }) => step === "music" || step === "ducking");
		expect(await mixStatus()).toMatchObject([
			{ step: "music", state: "fresh" }, { step: "ducking", state: "fresh" },
		]);
		await rm(join(project, "library/music/studio-loop.wav"));
		expect(await mixStatus()).toMatchObject([
			{ step: "music", state: "stale" }, { step: "ducking", state: "missing" },
		]);
		expect(bundle).not.toHaveBeenCalled();
	});

	it("disables the persistent bundle cache for the temporary render entry", async () => {
		expect(await runCli(["render", "example"], output, project)).toBe(0);
		expect(bundle).toHaveBeenCalledWith(
			expect.objectContaining({ enableCaching: false }),
		);
	});

	it("finds the generated video, shows progress and prints its output path and duration", async () => {
		expect(await runCli(["render", "example"], output, project)).toBe(0);
		expect(commands.render.effects).toEqual([
			"runs-code",
			"write-project-files",
		]);
		expect(output.error).toHaveBeenCalledWith("Rendering 50%");
		expect(output.log).toHaveBeenLastCalledWith(
			"videos/example/out/example.mp4 (3 s)",
		);
		expect(await readFile(join(directory, "out", "example.mp4"), "utf8")).toBe(
			"rendered video",
		);
		expect(renderMedia).toHaveBeenCalledWith(
			expect.objectContaining({
				codec: "h264",
				composition: expect.objectContaining({ durationInFrames: 90, fps: 30 }),
			}),
		);
	});

	it("passes local word timings and the scene start frame when rendering", async () => {
		const scriptPath = join(directory, "script.json");
		const script = JSON.parse(await readFile(scriptPath, "utf8"));
		script.scenes[0].narration = "Follow me.";
		script.scenes.push({ ...script.scenes[0], id: "ending", narration: "" });
		await writeFile(join(directory, "scenes", "ending.tsx"), "export default () => null;");
		await writeFile(scriptPath, JSON.stringify(script));

		const scene = vi.fn(() => null);
		const registerVideoCompositions = vi.fn(([video], renderVideo) => {
			const root = renderVideo({ video });
			for (const sequence of root.props.children) {
				sequence.props.children.type(sequence.props.children.props);
			}
		});
		vi.mocked(bundle).mockImplementation(async (...[options]) => {
			const entry = await readFile(typeof options === "string" ? options : options.entryPoint, "utf8");
			const { outputText } = transpileModule(entry, {
				fileName: "entry.jsx",
				compilerOptions: { jsx: JsxEmit.ReactJSX, module: ModuleKind.CommonJS, esModuleInterop: true },
			});
			runInNewContext(outputText, {
				exports: {},
				require(name: string) {
					if (name === "react/jsx-runtime") return { jsx, jsxs, Fragment };
					if (name === "remotion") return { Sequence: () => null };
					if (name === "motion-design-studio/runtime") return { registerVideoCompositions };
					if (name.endsWith(".tsx")) return scene;
					if (name.endsWith(".json")) return {};
					throw new Error(`Unexpected fixture import: ${name}`);
				},
			});
			return "bundle";
		});

		expect(await runCli(["render", "example"], output, project)).toBe(0);
		expect(scene).toHaveBeenCalledWith(expect.objectContaining({
			sceneStartFrame: 0,
			wordTimings: [
				{ word: "Follow", startSeconds: 0, endSeconds: 1.5 },
				{ word: "me", startSeconds: 1.5, endSeconds: 3 },
			],
		}));
		expect(scene).toHaveBeenCalledWith(expect.objectContaining({ sceneStartFrame: 90 }));
	});

	it.each(["burn", "srt", "both"] as const)("renders with --subtitles %s", async (mode) => {
		const scriptPath = join(directory, "script.json");
		const script = JSON.parse(await readFile(scriptPath, "utf8"));
		script.scenes[0].narration = "50% to $3M, -2.5";
		await writeFile(scriptPath, JSON.stringify(script));
		let entry = "";
		vi.mocked(bundle).mockImplementation(async (...[options]) => {
			entry = await readFile(typeof options === "string" ? options : options.entryPoint, "utf8");
			return "bundle";
		});

		expect(await runCli(["render", "example", "--subtitles", mode, "--json"], output, project)).toBe(0);
		const result = JSON.parse(output.log.mock.lastCall?.[0]);
		expect(result.warnings).toEqual([expect.stringContaining("Evenly spaced")]);
		expect(output.error).toHaveBeenCalledWith(expect.stringContaining("Evenly spaced"));
		expect(entry.includes('"burnSubtitles":true')).toBe(mode !== "srt");
		if (mode === "burn") {
			expect(result.subtitlesPath).toBeUndefined();
			return;
		}
		expect(result.subtitlesPath).toBe("videos/example/out/example.srt");
		expect(await readFile(join(project, result.subtitlesPath), "utf8")).toContain(
			"1\n00:00:00,000 --> 00:00:03,000\n50% to $3M, -2.5\n",
		);
	});

	it("rejects an unsupported subtitle mode before bundling", async () => {
		expect(await runCli(["render", "example", "--subtitles", "vtt"], output, project)).toBe(2);
		expect(bundle).not.toHaveBeenCalled();
	});

	it("chooses a common free name when a previous SRT occupies the first name", async () => {
		const previous = join(directory, "out", "example.srt");
		await writeFile(previous, "previous subtitles");
		expect(await runCli(["render", "example", "--subtitles=srt", "--json"], output, project)).toBe(0);
		expect(JSON.parse(output.log.mock.lastCall?.[0])).toMatchObject({
			path: "videos/example/out/example-2.mp4",
			subtitlesPath: "videos/example/out/example-2.srt",
		});
		expect(await readFile(previous, "utf8")).toBe("previous subtitles");
		expect((await readdir(join(directory, "out"))).sort()).toEqual([
			"example-2.mp4", "example-2.srt", "example.srt",
		]);
	});

	it("uses the GIF codec saved in the video and preserves earlier exports", async () => {
		const file = join(directory, "video.json");
		const video = JSON.parse(await readFile(file, "utf8"));
		video.render.codec = "gif";
		await writeFile(file, JSON.stringify(video));
		const previous = join(directory, "out", "example.gif");
		await writeFile(previous, "previous export");

		expect(await runCli(["render", "example"], output, project)).toBe(0);
		expect(output.log).toHaveBeenLastCalledWith(
			"videos/example/out/example-2.gif (3 s)",
		);
		expect(renderMedia).toHaveBeenCalledWith(
			expect.objectContaining({ codec: "gif" }),
		);
		expect(await readFile(previous, "utf8")).toBe("previous export");
		expect(JSON.parse(await readFile(file, "utf8")).render).toEqual({
			codec: "gif",
		});
	});

	it("samples a high-frame-rate GIF and holds its last frame through the end", async () => {
		const videoPath = join(directory, "video.json");
		const scriptPath = join(directory, "script.json");
		const video = JSON.parse(await readFile(videoPath, "utf8"));
		const script = JSON.parse(await readFile(scriptPath, "utf8"));
		video.render.codec = "gif";
		video.fps = 120;
		script.scenes[0].targetDurationSeconds = 13 / 120;
		await writeFile(videoPath, JSON.stringify(video));
		await writeFile(scriptPath, JSON.stringify(script));
		const composition = await selectComposition({
			serveUrl: "bundle",
			id: "example",
		});
		vi.mocked(selectComposition).mockResolvedValue({
			...composition,
			fps: 120,
			durationInFrames: 13,
		});

		expect(await runCli(["render", "example"], output, project)).toBe(0);
		expect(output.log).toHaveBeenLastCalledWith(
			"videos/example/out/example.gif (0.11 s)",
		);
		const [encoding] = vi.mocked(renderMedia).mock.lastCall ?? [];
		expect(encoding).toMatchObject({ everyNthFrame: 3, frameRange: [0, 9] });
		expect(
			encoding?.ffmpegOverride?.({ type: "stitcher", args: ["video.gif"] }),
		).toEqual(["-final_delay", "3", "video.gif"]);
	});

	it.each([
		{ args: [] },
		{ args: ["../example"] },
		{ args: ["example", "unexpected"] },
	])(
		"rejects invalid arguments before running scene code ($args)",
		async ({ args }) => {
			expect(await runCli(["render", ...args], output, project)).toBe(2);
			expect(bundle).not.toHaveBeenCalled();
		},
	);

	it("reports an unknown video without running scene code", async () => {
		expect(await runCli(["render", "missing"], output, project)).toBe(1);
		expect(output.error).toHaveBeenLastCalledWith("Video not found.");
		expect(bundle).not.toHaveBeenCalled();
	});

	it("rejects an output directory that points outside the project", async () => {
		const out = join(directory, "out");
		const outside = join(temporary, "outside");
		await mkdir(outside);
		await rm(out, { recursive: true });
		await symlink(outside, out, "dir");

		expect(await runCli(["render", "example"], output, project)).toBe(1);
		expect(bundle).not.toHaveBeenCalled();
		expect(await readdir(outside)).toEqual([]);
	});

	it.each([
		{
			path: "assets/images/linked.svg",
			kind: "file",
			message: "Assets must be regular files or directories.",
		},
		{
			path: "assets",
			kind: "dir",
			message: "Asset roots must be local directories.",
		},
		{
			path: "videos/example/scenes/intro.tsx",
			kind: "file",
			message: "Expected a local file at videos/example/scenes/intro.tsx.",
		},
		{
			path: "theme/tokens.json",
			kind: "file",
			message: "Expected a local file at theme/tokens.json.",
		},
		{
			path: "theme/sounds.json",
			kind: "file",
			message: "Expected a local file at theme/sounds.json.",
		},
	] as const)(
		"refuses a symlink at $path before bundling",
		async ({ path, kind, message }) => {
			const outside = join(temporary, "outside");
			if (kind === "dir") await mkdir(outside);
			else await writeFile(outside, "outside");
			const target = join(project, path);
			await rm(target, { recursive: true, force: true });
			await symlink(outside, target, kind);

			expect(await runCli(["render", "example"], output, project)).toBe(1);
			expect(output.error).toHaveBeenLastCalledWith(message);
			expect(bundle).not.toHaveBeenCalled();
			expect(await readdir(join(directory, "out"))).toEqual([]);
		},
	);

	it("stages regular assets at their project-relative paths for the renderer", async () => {
		const paths = [
			"assets/images/icon.svg",
			"library/sfx/pop.wav",
			"videos/example/audio/voice.wav",
		];
		for (const path of paths) await writeFile(join(project, path), path);
		const physics = await bakeFixture();
		const artifact = `${physics}/main.mdsb`;
		const bytes = await readFile(join(project, artifact));
		vi.mocked(bundle).mockImplementationOnce(async (...[options]) => {
			if (typeof options === "string" || !options.publicDir)
				throw new Error("Missing public directory");
			for (const path of paths)
				expect(await readFile(join(options.publicDir, path), "utf8")).toBe(
					path,
				);
			expect(await readFile(join(options.publicDir, artifact))).toEqual(bytes);
			await expect(readFile(join(options.publicDir, physics, "scene.mjs"))).rejects.toMatchObject({ code: "ENOENT" });
			return "bundle";
		});

		expect(await runCli(["render", "example"], output, project)).toBe(0);
	});

	it("reports when a physics bake no longer matches its simulation", async () => {
		const physics = await bakeFixture();
		const status = async () =>
			(await commands.status.run({ videoSlug: "example" }, { projectRoot: project }))
				.steps.find(({ step }) => step === "physics");
		expect(await status()).toMatchObject({ simulation: "main", state: "fresh" });
		await writeFile(join(project, physics, "scene.mjs"), "throw new Error('must not execute');");
		expect(await status()).toMatchObject({
			simulation: "main",
			state: "stale",
			nextCommand: ["bake", "--simulation", "main", "example"],
		});
	});

	it("refuses a stale physics bake before bundling the render", async () => {
		const physics = await bakeFixture();
		await writeFile(join(project, physics, "scene.mjs"), "throw new Error('must not execute');");
		expect(await runCli(["render", "example", "--json"], output, project)).toBe(1);
		expect(JSON.parse(output.error.mock.lastCall?.[0])).toMatchObject({ code: "stale-bake" });
		expect(bundle).not.toHaveBeenCalled();
	});

	it("announces the first browser download on stderr and emits a single JSON result", async () => {
		const composition = await selectComposition({
			serveUrl: "bundle",
			id: "example",
		});
		vi.mocked(selectComposition).mockImplementationOnce(
			async ({ onBrowserDownload }) => {
				const download = onBrowserDownload?.({ chromeMode: "headless-shell" });
				expect(download?.version).toBeNull();
				expect(output.error).toHaveBeenLastCalledWith(
					"Downloading Chrome Headless Shell...",
				);
				expect(output.log).not.toHaveBeenCalled();
				return composition;
			},
		);

		expect(await runCli(["render", "example", "--json"], output, project)).toBe(
			0,
		);
		expect(output.log.mock.calls).toEqual([
			[
				JSON.stringify({
					path: "videos/example/out/example.mp4",
					durationSeconds: 3,
				}),
			],
		]);
	});

	it("rejects duplicate JSON flags and writes a JSON error", async () => {
		expect(
			await runCli(["render", "example", "--json", "--json"], output, project),
		).toBe(2);
		expect(JSON.parse(output.error.mock.lastCall?.[0])).toMatchObject({
			code: "invalid-input",
		});
		expect(output.log).not.toHaveBeenCalled();
		expect(bundle).not.toHaveBeenCalled();
	});

	it.each(["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"])(
		"copies a completed export without overwriting an earlier file when linking fails with %s",
		async (code) => {
			const previous = join(directory, "out", "example.mp4");
			await writeFile(previous, "previous export");
			vi.mocked(link).mockRejectedValue(
				Object.assign(new Error("Cannot link"), { code }),
			);

			expect(await runCli(["render", "example"], output, project)).toBe(0);
			expect(await readFile(previous, "utf8")).toBe("previous export");
			expect(
				await readFile(join(directory, "out", "example-2.mp4"), "utf8"),
			).toBe("rendered video");
			expect((await readdir(join(directory, "out"))).sort()).toEqual([
				"example-2.mp4",
				"example.mp4",
			]);
		},
	);

	it.each([
		{
			name: "a syntax error with a colored code frame",
			message: [
				"Module build failed (from builtin:swc-loader):",
				"  ├─▶   × Syntax Error: Expression expected",
				"\u001b[2m  │   \u001b[0m\u001b[2m1\u001b[0m │ export default function Intro() {",
				"\u001b[2m  │   \u001b[0m\u001b[2m2\u001b[0m │ return <div>{</div>; } // private-value",
				"\u001b[2m  │   \u001b[0m   · \u001b[35;1m          ─\u001b[0m",
			].join("\n"),
			reason: "Syntax error in the scene source.",
			suffix: ":2",
		},
		{
			name: "a syntax error without a location",
			message:
				"Module build failed (from builtin:swc-loader):\nSyntax Error: private-value",
			reason: "Syntax error in the scene source.",
			suffix: "",
		},
		{
			name: "a missing import whose location refers to compiled code",
			message: [
				"Module not found: Can't resolve './private-value' in '/project'",
				"   ╭─[41:0]",
				'41 │ import missing from "./private-value";',
				"   · ──────────────────────────────────────",
			].join("\n"),
			loc: "41:1-37",
			reason: "A module import could not be resolved.",
			suffix: "",
		},
		{
			name: "a syntax error with a location in the code frame header",
			message:
				"Syntax Error: Expression expected\n   ╭─[5:7]\n 5 │ private-value",
			reason: "Syntax error in the scene source.",
			suffix: ":5",
		},
	])(
		"reports $name without printing source or build internals",
		async ({ message, loc, reason, suffix }) => {
			vi.mocked(bundle).mockImplementationOnce(async (...[options]) => {
				if (typeof options === "string")
					throw new Error("Missing bundle options");
				const config = await options.rspackOverride?.({});
				const [diagnostics] = config?.plugins ?? [];
				if (
					!diagnostics ||
					typeof diagnostics !== "object" ||
					!("apply" in diagnostics) ||
					!options.rootDir
				) {
					throw new Error("Missing the diagnostics plugin");
				}
				const stats = {
					toJson: () => ({
						errors: [
							{ moduleName: "./videos/example/scenes/intro.tsx", message, loc },
						],
					}),
				};
				const compiler = {
					context: options.rootDir,
					hooks: {
						done: {
							tap: (
								_name: string,
								callback: (compilation: typeof stats) => void,
							) => callback(stats),
						},
					},
				};
				diagnostics.apply(
					compiler as unknown as ReturnType<
						typeof BundlerInternals.createRspackCompiler
					>,
				);
				throw new Error("Bundling failed");
			});

			expect(
				await runCli(["render", "example", "--json"], output, project),
			).toBe(1);
			expect(output.error).toHaveBeenLastCalledWith(
				JSON.stringify({
					code: "check-failed",
					message: `Could not compile videos/example/scenes/intro.tsx${suffix}. ${reason}`,
				}),
			);
			expect(output.log).not.toHaveBeenCalled();
		},
	);

	it("cleans up an interrupted export and keeps raw errors out of CLI output", async () => {
		vi.mocked(renderMedia).mockImplementationOnce(
			async ({ outputLocation }) => {
				await writeFile(String(outputLocation), "partial export");
				throw new Error("private-value");
			},
		);

		expect(await runCli(["render", "example"], output, project)).toBe(1);
		expect(output.error).toHaveBeenLastCalledWith(
			"Could not encode the video.",
		);
		expect(await readdir(join(directory, "out"))).toEqual([]);
		expect(output.log).not.toHaveBeenCalled();
	});
});

describe("worker staging", () => {
	const close = vi.fn(async () => {});
	const browser = { close } as unknown as Awaited<ReturnType<typeof openBrowser>>;
	let work: string;

	beforeEach(async () => {
		work = await mkdtemp(join(await realpath(temporary), "worker-"));
		vi.mocked(ensureBrowser).mockResolvedValue({ type: "user-defined-path", path: "/fake/chromium" });
		vi.mocked(openBrowser).mockResolvedValue(browser);
	});

	async function stage(report = vi.fn(), runtime?: string) {
		const { videos: [video] } = await prepareVideoCompositions({ projectDirectory: project });
		if (!video) throw new Error("Missing example composition.");
		return composeVideoRenderer(runtime).stageRender(
			{ projectDirectory: project, video: { ...video, codec: "gif", fps: 60 } },
			work,
			{ signal: new AbortController().signal, report },
		);
	}

	it("uses the same restricted browser to select and render the composition", async () => {
		await stage();
		expect(openBrowser).toHaveBeenCalledWith("chrome", expect.objectContaining({
			chromiumOptions: { flags: expect.objectContaining({ "proxy-bypass-list": "<-loopback>" }) },
		}));
		expect(selectComposition).toHaveBeenCalledWith(expect.objectContaining({ puppeteerInstance: browser }));
		expect(renderMedia).toHaveBeenCalledWith(expect.objectContaining({ puppeteerInstance: browser }));
	});

	it("reports measured browser download progress", async () => {
		vi.mocked(ensureBrowser).mockImplementationOnce(async (options) => {
			options?.onBrowserDownload?.({ chromeMode: "headless-shell" }).onProgress({
				downloadedBytes: 50, totalSizeInBytes: 100, percent: 0.5, alreadyAvailable: false,
			});
			return { type: "user-defined-path", path: "/fake/chromium" };
		});
		const report = vi.fn();
		await stage(report);
		expect(report).toHaveBeenCalledWith({ phase: "browser-download", percentage: 50 });
	});

	it("reports encoding with the actual frame count after frame capture", async () => {
		vi.mocked(renderMedia).mockImplementationOnce(async ({ onStart, onProgress }) => {
			onStart?.({ frameCount: 12, resolvedConcurrency: 1, parallelEncoding: false });
			onProgress?.({ renderedFrames: 12, progress: 0.9, encodedFrames: 0, renderedDoneIn: 100,
				encodedDoneIn: null, renderEstimatedTime: 50, stitchStage: "muxing" });
			return { buffer: null, slowestFrames: [], contentType: "image/gif" };
		});
		const report = vi.fn();
		await stage(report);
		expect(report).toHaveBeenCalledWith({ phase: "encoding", renderedFrames: 12, totalFrames: 12 });
	});

	it("stages a GIF sampled at every second frame at 60 fps", async () => {
		const { exportPath } = await stage();
		expect(exportPath).toBe(join(work, "video.gif"));
		expect(renderMedia).toHaveBeenCalledWith(expect.objectContaining({ everyNthFrame: 2 }));
		expect(await readFile(exportPath, "utf8")).toBe("rendered video");
	});

	it("keeps staging pending until the browser closes", async () => {
		const closing = Promise.withResolvers<void>();
		close.mockReturnValueOnce(closing.promise);
		const staged = vi.fn();
		const rendering = stage().then(staged);
		try {
			await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
			expect(staged).not.toHaveBeenCalled();
		} finally {
			closing.resolve();
			await rendering;
		}
	});

	it("preserves the render error if browser cleanup also fails", async () => {
		const failure = Object.assign(new Error("render failed"), { frame: 3 });
		vi.mocked(renderMedia).mockRejectedValueOnce(failure);
		close.mockRejectedValueOnce(new Error("close failed"));
		await expect(stage()).rejects.toBe(failure);
	});

	it("reports a browser cleanup error after a successful render", async () => {
		const failure = new Error("close failed");
		close.mockRejectedValueOnce(failure);
		await expect(stage()).rejects.toBe(failure);
	});

	async function stageWithRealBundler() {
		const actual = await vi.importActual<typeof import("@remotion/bundler")>("@remotion/bundler");
		vi.mocked(bundle).mockImplementationOnce(actual.bundle);
		const runtime = join(await realpath(temporary), "runtime.mjs");
		await writeFile(runtime, "export function registerVideoCompositions() {}");
		await writeFile(join(directory, "scenes", "intro.tsx"),
			'import { label } from "./helper"; export default () => <div>{label}</div>;');
		await writeFile(join(directory, "scenes", "helper.ts"), 'export { label } from "./label";');
		return stage(vi.fn(), runtime);
	}

	it("bundles an indirect project import with the installed render dependencies", async () => {
		await writeFile(join(directory, "scenes", "label.ts"), 'export const label = "local scene";');
		await expect(stageWithRealBundler()).resolves.toMatchObject({ extension: "gif" });
	});

	it.each([undefined, 42])("refuses a resolved scene import with invalid resource %s", async (resource) => {
		vi.mocked(bundle).mockImplementationOnce(async (...[options]) => {
			if (typeof options === "string") throw new Error("Missing bundle options");
			const config = await options.rspackOverride?.({});
			const [, boundary] = config?.plugins ?? [];
			if (!boundary || typeof boundary !== "object" || !("apply" in boundary)) {
				throw new Error("Missing the import boundary plugin");
			}
			const tapPromise = vi.fn<(name: string, callback: (data: { createData: { resource: unknown } }) => Promise<void>) => void>();
			const factory = { hooks: { afterResolve: { tapPromise } } };
			boundary.apply({
				hooks: {
					normalModuleFactory: { tap: (_name: string, callback: (moduleFactory: typeof factory) => void) => callback(factory) },
					contextModuleFactory: { tap: vi.fn() },
				},
			} as unknown as ReturnType<typeof BundlerInternals.createRspackCompiler>);
			const callback = tapPromise.mock.calls[0]?.[1];
			if (!callback) throw new Error("Missing the normal module resolution hook");
			await callback({ createData: { resource } });
			return "/unused";
		});
		await expect(stage()).rejects.toThrow("Scene imports must resolve to project files or installed dependencies.");
		expect(selectComposition).not.toHaveBeenCalled();
	});

	it("refuses an indirect scene import through a symlink outside the project", async () => {
		const external = join(temporary, "label.ts");
		await writeFile(external, 'export const label = "external fixture";');
		await symlink(external, join(directory, "scenes", "label.ts"), "file");
		await expect(stageWithRealBundler()).rejects.toThrow("Scene imports must resolve to project files or installed dependencies.");
		expect(selectComposition).not.toHaveBeenCalled();
	});
});
