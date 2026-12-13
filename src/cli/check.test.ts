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
import { commands } from "../catalog/compose.js";
import { runCli } from "./run.js";

const { close, contactSheet } = vi.hoisted(() => ({
	close: vi.fn(),
	contactSheet: vi.fn(),
}));
vi.mock("@remotion/bundler", async (importOriginal) => ({
	...(await importOriginal<typeof import("@remotion/bundler")>()),
	bundle: vi.fn(),
}));
vi.mock("@remotion/renderer", () => ({
	ensureBrowser: vi.fn(),
	openBrowser: vi.fn(),
	renderMedia: vi.fn(),
	renderStill: vi.fn(),
	selectComposition: vi.fn(),
}));
vi.mock("../render/infrastructure/check-artifacts.js", () => ({
	writeContactSheet: contactSheet,
	measureLoudness: async () => -18.2,
}));

const output = { log: vi.fn(), error: vi.fn() };
const videoPath = "videos/example";
let project: string;

beforeEach(async () => {
	vi.resetAllMocks();
	project = await mkdtemp(join(tmpdir(), "mds-check-"));
	const initialized = join(project, "project");
	expect(await runCli(["init", initialized, "--no-install"], output)).toBe(0);
	output.log.mockClear();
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
	contactSheet.mockImplementation(async (paths: string[], output: string) => {
		await writeFile(
			output,
			(await Promise.all(paths.map((path) => readFile(path, "utf8")))).join(
				",",
			),
		);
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
		expect(JSON.parse(output.log.mock.lastCall?.[0]).loudnessLufs).toBe(-18.2);
	});

	it.each([
		"<div style={{ border: 0, outline: 0, background: 0 }} />",
		'<div>{["#100", "#2026", "lab(s)"].join(" ")}</div>',
		'{ const data = { Date: "Monday", colorStops: 3 }; return <div>{data.Date}</div>; }',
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
			"{ const { random } = Math; return random(); }",
			"Use seeded randomness instead of Math.random.",
		],
		["Date.now()", "Use the frame clock instead of Date."],
		["new Date()", "Use the frame clock instead of Date."],
		["globalThis['Date'].now()", "Use the frame clock instead of Date."],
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
		vi.mocked(renderStill).mockRejectedValueOnce(
			new Error("private provider details"),
		);
		expect(await runCli(["check", "example"], output, root)).toBe(1);
		expect(output.error).toHaveBeenCalledWith(
			"Could not render the check artifacts.",
		);
		expect(await readdir(join(root, videoPath, "out"))).toEqual([]);
		expect(close).toHaveBeenCalledTimes(1);
	});
});
