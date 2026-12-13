import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundle } from "@remotion/bundler";
import {
	ensureBrowser,
	openBrowser,
	renderMedia,
	renderStill,
	selectComposition,
} from "@remotion/renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, composeInit } from "../catalog/compose.js";
import { runCli } from "./run.js";

const { close, contactSheet, measure } = vi.hoisted(() => ({
	close: vi.fn(),
	contactSheet: vi.fn(),
	measure: vi.fn(),
}));
vi.mock("@remotion/bundler", async (importOriginal) => ({
	...(await importOriginal<typeof import("@remotion/bundler")>()),
	bundle: vi.fn(),
}));
vi.mock("@remotion/renderer", async (importOriginal) => ({
	...(await importOriginal<typeof import("@remotion/renderer")>()),
	ensureBrowser: vi.fn(),
	openBrowser: vi.fn(),
	renderMedia: vi.fn(),
	renderStill: vi.fn(),
	selectComposition: vi.fn(),
}));
vi.mock("../render/infrastructure/check-artifacts.js", () => ({
	checkAudioBatchSeconds: 10,
	checkAudioSampleRate: 48_000,
	writeContactSheet: contactSheet,
	measureLoudness: measure,
}));

const output = { log: vi.fn(), error: vi.fn() };
const videoPath = "videos/example";
let project: string;

beforeEach(async () => {
	vi.resetAllMocks();
	project = await mkdtemp(join(tmpdir(), "mds-check-"));
	const initialized = join(project, "project");
	await composeInit({ load: async () => [] }).run({ directory: initialized, install: false });
	const file = join(initialized, videoPath, "script.json");
	const script = JSON.parse(await readFile(file, "utf8"));
	script.scenes[0].targetDurationSeconds = 1;
	script.scenes[1].targetDurationSeconds = 1.5;
	await writeFile(file, JSON.stringify(script));
	const videoFile = join(initialized, videoPath, "video.json");
	const video = JSON.parse(await readFile(videoFile, "utf8"));
	delete video.musicBeds;
	await writeFile(videoFile, JSON.stringify(video));
	vi.mocked(bundle).mockResolvedValue("bundle");
	vi.mocked(ensureBrowser).mockResolvedValue({
		type: "local-puppeteer-browser",
		path: "chrome",
	});
	vi.mocked(openBrowser).mockResolvedValue({ close } as unknown as Awaited<
		ReturnType<typeof openBrowser>
	>);
	vi.mocked(selectComposition).mockResolvedValue({
		id: "example",
		width: 1920,
		height: 1080,
		fps: 30,
		durationInFrames: 75,
		props: {},
		defaultProps: {},
		defaultCodec: null,
		defaultOutName: null,
		defaultVideoImageFormat: null,
		defaultPixelFormat: null,
		defaultProResProfile: null,
		defaultSampleRate: null,
	});
	vi.mocked(renderStill).mockImplementation(async ({ frame, output }) => {
		await writeFile(String(output), String(frame));
		return { buffer: null, contentType: "image/png" };
	});
	contactSheet.mockImplementation(
		async (paths: AsyncIterable<string>, _count: number, output: string) => {
			const frames: string[] = [];
			for await (const path of paths) frames.push(await readFile(path, "utf8"));
			await writeFile(output, frames.join(","));
		},
	);
	measure.mockImplementation(async (paths: AsyncIterable<string>) => {
		for await (const path of paths) expect(path).toMatch(/mix\.wav$/);
		return { loudnessLufs: -18.2, truePeakDbtp: -2.35 };
	});
	vi.mocked(renderMedia).mockResolvedValue({
		buffer: null,
		slowestFrames: [],
		contentType: "audio/wav",
	});
});

afterEach(async () => {
	await rm(project, { recursive: true, force: true });
});

describe("check command", () => {
	it("writes ordered midpoint stills and a contact sheet", async () => {
		const root = join(project, "project");
		const scenePath = join(root, videoPath, "scenes/intro.tsx");
		const scene = await readFile(scenePath, "utf8");
		await writeFile(
			scenePath,
			`// Math.random(), Date.now(), and #fff are examples only.\n${scene}`,
		);
		expect(await runCli(["check", "example", "--json"], output, root)).toBe(0);
		expect(commands.check.effects).toEqual([
			"runs-code",
			"write-project-files",
		]);
		expect(bundle).toHaveBeenCalledTimes(1);
		expect(close).toHaveBeenCalledTimes(1);
		const report = JSON.parse(output.log.mock.lastCall?.[0]);
		expect(report.stills.map(({ frame }: { frame: number }) => frame)).toEqual([
			15, 52,
		]);
		expect(report.contactSheet).toMatch(
			/^videos\/example\/out\/check-[^/]+\/contact-sheet\.png$/,
		);
		expect(await readFile(join(root, report.contactSheet), "utf8")).toBe(
			"15,52",
		);
		for (const { path, frame } of report.stills)
			expect(await readFile(join(root, path), "utf8")).toBe(String(frame));
	});

	it("reports the integrated loudness of the rendered mix", async () => {
		const root = join(project, "project");
		expect(await runCli(["check", "example", "--json"], output, root)).toBe(0);
		expect(renderMedia).toHaveBeenCalledWith(
			expect.objectContaining({ codec: "wav" }),
		);
		expect(JSON.parse(output.log.mock.lastCall?.[0])).toMatchObject({
			loudnessLufs: -18.2,
			truePeakDbtp: -2.35,
		});
	});

	it("measures a continuous mix in consecutive bounded frame ranges", async () => {
		const root = join(project, "project");
		const composition = await selectComposition({
			id: "example",
			serveUrl: "bundle",
		});
		vi.mocked(selectComposition).mockResolvedValue({
			...composition,
			durationInFrames: 725,
		});
		expect(await runCli(["check", "example"], output, root)).toBe(0);
		expect(
			vi.mocked(renderMedia).mock.calls.map(([options]) => options.frameRange),
		).toEqual([
			[0, 299],
			[300, 599],
			[600, 724],
		]);
		expect(measure).toHaveBeenCalledTimes(1);
		expect(output.log.mock.lastCall?.[0]).toContain("-18.2 LUFS, -2.35 dBTP");
	});

	it("reports the original line of a static color binding", async () => {
		const root = join(project, "project");
		const path = `${videoPath}/scenes/intro.tsx`;
		await writeFile(
			join(root, path),
			'const accent = "#fff";\nconst shade = accent;\nexport default () => <div style={{ color: shade }} />;',
		);
		expect(await runCli(["check", "example"], output, root)).toBe(1);
		expect(output.error).toHaveBeenLastCalledWith(
			`${path}:1 Use a theme token for colors.`,
		);
		expect(bundle).not.toHaveBeenCalled();
	});

	it("leaves out absent when a scene fails source validation", async () => {
		const root = join(project, "project");
		const directory = join(root, videoPath);
		await rm(join(directory, "out"), { recursive: true });
		await writeFile(
			join(directory, "scenes/intro.tsx"),
			'export default () => <div style={{ color: "#fff" }} />;',
		);
		const entries = await readdir(directory);
		expect(await runCli(["check", "example"], output, root)).toBe(1);
		expect(await readdir(directory)).toEqual(entries);
		expect(bundle).not.toHaveBeenCalled();
	});

	it.each([
		"<div style={{ border: 0, outline: 0, background: 0 }} />",
		'<div>{["#100", "#2026", "lab(s)"].join(" ")}</div>',
		'{ const data = { Date: "Monday", colorStops: 3 }; return <div>{data.Date}</div>; }',
		"{ const Math = { random: () => 1 }, Date = { now: () => 0 }; return <div>{Math.random() + Date.now()}</div>; }",
		'{ const accent = "#100"; { const accent = "currentColor"; return <div style={{ color: accent }} />; } }',
	])("accepts scene text and layout %s", async (scene) => {
		const root = join(project, "project");
		await writeFile(
			join(root, videoPath, "scenes/intro.tsx"),
			`export default () => ${scene};`,
		);
		expect(await runCli(["check", "example"], output, root)).toBe(0);
	});

	it.each([
		['<div style={{ color: "#fff" }} />', "Use a theme token for colors."],
		['<rect fill="rebeccapurple" />', "Use a theme token for colors."],
		[
			'<div style={{ backgroundImage: "linear-gradient(#fff, #000)" }} />',
			"Use a theme token for colors.",
		],
		[
			'<div style={{ border: "1px solid red" }} />',
			"Use a theme token for colors.",
		],
		[
			'<div style={{ color: true ? `red` : "blue" }} />',
			"Use a theme token for colors.",
		],
		[
			'{ const colors = ["red", "blue"]; return <div>{colors[0]}</div>; }',
			"Use a theme token for colors.",
		],
		[
			'{ const fill = (color = "red") => color; return <div>{fill()}</div>; }',
			"Use a theme token for colors.",
		],
		[
			'<div style={{ background: "linear-gradient(#fff, currentColor)" }} />',
			"Use a theme token for colors.",
		],
		["Math.random()", "Use seeded randomness instead of Math.random."],
		["Math['random']()", "Use seeded randomness instead of Math.random."],
		["window.Math.random()", "Use seeded randomness instead of Math.random."],
		["Math[`random`]()", "Use seeded randomness instead of Math.random."],
		[
			"{ const M = Math; return M.random(); }",
			"Use seeded randomness instead of Math.random.",
		],
		[
			"{ const r = Math.random; return r(); }",
			"Use seeded randomness instead of Math.random.",
		],
		[
			"{ const { random } = Math; return random(); }",
			"Use seeded randomness instead of Math.random.",
		],
		["Date.now()", "Use the frame clock instead of Date."],
		["new Date()", "Use the frame clock instead of Date."],
		["globalThis['Date'].now()", "Use the frame clock instead of Date."],
		[
			"{ const { Date: Clock } = globalThis; return Clock.now(); }",
			"Use the frame clock instead of Date.",
		],
		[
			"{ const Clock = globalThis.Date; return Clock.now(); }",
			"Use the frame clock instead of Date.",
		],
	])(
		"rejects %s with its source location before bundling",
		async (expression, message) => {
			const root = join(project, "project");
			const path = `${videoPath}/scenes/intro.tsx`;
			await writeFile(
				join(root, path),
				`// comment\nexport default () => ${expression};`,
			);
			expect(await runCli(["check", "example", "--json"], output, root)).toBe(
				1,
			);
			expect(JSON.parse(output.error.mock.lastCall?.[0])).toEqual({
				code: "check-failed",
				message: `${path}:2 ${message}`,
			});
			expect(bundle).not.toHaveBeenCalled();
		},
	);

	it("rejects a scene with no display frame before running project code", async () => {
		const root = join(project, "project");
		const file = join(root, videoPath, "script.json");
		const script = JSON.parse(await readFile(file, "utf8"));
		script.scenes[0].targetDurationSeconds = 0.99;
		script.scenes[1].targetDurationSeconds = 0.001;
		await writeFile(file, JSON.stringify(script));
		expect(await runCli(["check", "example"], output, root)).toBe(1);
		expect(output.error).toHaveBeenCalledWith(
			"videos/example/script.json: Scene 2 (product-shot) has no display frame.",
		);
		expect(bundle).not.toHaveBeenCalled();
	});

	it("reports invalid script timing with its scene and field", async () => {
		const root = join(project, "project");
		const file = join(root, videoPath, "script.json");
		const script = JSON.parse(await readFile(file, "utf8"));
		script.scenes[0].targetDurationSeconds = -1;
		await writeFile(file, JSON.stringify(script));
		expect(await runCli(["check", "example"], output, root)).toBe(1);
		expect(output.error).toHaveBeenCalledWith(
			expect.stringMatching(
				/videos\/example\/script\.json.*Scene 1.*targetDurationSeconds/,
			),
		);
		expect(bundle).not.toHaveBeenCalled();
	});

	it("publishes no partial artifacts after a rendering failure", async () => {
		const root = join(project, "project");
		const out = join(root, videoPath, "out");
		await rm(out, { recursive: true });
		vi.mocked(renderStill).mockRejectedValueOnce(
			new Error("private provider details"),
		);
		expect(await runCli(["check", "example"], output, root)).toBe(1);
		expect(output.error).toHaveBeenCalledWith(
			"Could not render the check artifacts.",
		);
		await expect(readdir(out)).rejects.toMatchObject({ code: "ENOENT" });
		expect(close).toHaveBeenCalledTimes(1);
	});
});
