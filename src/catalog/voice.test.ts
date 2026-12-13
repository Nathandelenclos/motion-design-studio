import { randomUUID } from "node:crypto";
import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cost } from "../shared/index.js";
import { runCli } from "../cli/run.js";
import { FakeSpeechSynthesizer } from "../../test/fixtures/fake-speech-synthesizer.js";
import {
	composeSpending,
	composeVoice,
	prepareVideoCompositions,
} from "./compose.js";

let root: string;
let project: string;
let configuration: string;
let audio: string;
const input = { videoSlug: "intro" };

async function script(...narrations: string[]) {
	await writeFile(
		join(project, "videos/intro/script.json"),
		JSON.stringify({
			$schema: "script",
			scenes: narrations.map((narration, index) => ({
				id: `scene-${index}`,
				narration,
				targetDurationSeconds: 2,
				intent: "",
				visualNotes: "",
			})),
		}),
	);
}

beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "mds-voice-"));
	project = join(root, "project");
	configuration = join(root, "local");
	audio = join(project, "videos/intro/audio");
	await mkdir(join(project, "videos/intro"), { recursive: true });
	await writeFile(
		join(project, "motion.json"),
		'{"budget":{"usdMicros":1000}}',
	);
	await writeFile(
		join(project, "videos/intro/video.json"),
		JSON.stringify({
			$schema: "video",
			title: "Intro",
			fps: 30,
			format: { width: 1920, height: 1080 },
			render: { codec: "h264" },
		}),
	);
	await script("First line", "", "Second line");
});

afterEach(async () => {
	await rm(root, { force: true, recursive: true });
});

describe("voice command", () => {
	it("quotes the misses without creating artifacts, claims or provider sessions", async () => {
		const fake = new FakeSpeechSynthesizer();
		const voice = composeVoice(fake);
		const scope = { project, configuration };
		await expect(voice.prepare(input, scope)).resolves.toEqual({
			estimate: 42,
			overwrites: [],
		});
		await expect(
			voice.run({ ...input, estimateOnly: true }, scope),
		).resolves.toEqual({ estimate: 42 });
		expect(fake.attempts).toBe(0);
		expect(await readdir(project)).toEqual(["motion.json", "videos"]);
		await expect(readdir(audio)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("denies missing grants, low ceilings and insufficient budgets before synthesis", async () => {
		const fake = new FakeSpeechSynthesizer();
		const voice = composeVoice(fake);
		const scope = { project, configuration };
		await expect(
			voice.run({ ...input, maxCost: 42 }, scope),
		).rejects.toMatchObject({ code: "confirmation-required" });
		await composeSpending(project, configuration).grant.execute(1000);
		await expect(
			voice.run({ ...input, maxCost: 41 }, scope),
		).rejects.toMatchObject({ code: "confirmation-required" });
		await writeFile(
			join(project, "motion.json"),
			'{"budget":{"usdMicros":41}}',
		);
		await expect(
			voice.run({ ...input, maxCost: 42 }, scope),
		).rejects.toMatchObject({ code: "budget-exceeded" });
		expect(fake.attempts).toBe(0);
		expect(
			(await composeSpending(project, configuration).costs.execute()).openCalls,
		).toEqual([]);
	});

	it("publishes only voiced scenes, uses measured durations and settles reported usage", async () => {
		const fake = new FakeSpeechSynthesizer();
		const voice = composeVoice(fake);
		const scope = { project, configuration };
		await composeSpending(project, configuration).grant.execute(1000);
		const result = await voice.run({ ...input, maxCost: 42 }, scope);
		expect(result).toEqual({
			estimate: 42,
			result: {
				clips: [
					{
						sceneId: "scene-0",
						path: "videos/intro/audio/narration-scene-0.wav",
						durationSeconds: 1,
						startSeconds: 0,
					},
					{
						sceneId: "scene-2",
						path: "videos/intro/audio/narration-scene-2.wav",
						durationSeconds: 1,
						startSeconds: 3,
					},
				],
			},
		});
		const metadata = JSON.parse(
			await readFile(join(audio, "narration-scene-0.json"), "utf8"),
		);
		expect(metadata).toMatchObject({
			wordTimings: [],
			provider: "openai",
			durationSeconds: 1,
		});
		expect(await voice.run(input, scope)).toMatchObject({ estimate: 0 });
		expect(fake.attempts).toBe(2);
		expect(
			await composeSpending(project, configuration).costs.execute(),
		).toMatchObject({ total: 21, reserved: 0 });
		expect(
			await prepareVideoCompositions({ projectDirectory: project }),
		).toMatchObject({
			videos: [
				{
					durationInFrames: 120,
					narration: [{ startFrame: 0 }, { startFrame: 90 }],
				},
			],
		});
	});

	it("requires a terminal to replace changed or corrupt clips", async () => {
		const fake = new FakeSpeechSynthesizer();
		const voice = composeVoice(fake);
		const confirm = vi.fn(async () => true);
		await voice.run(input, { project, configuration, confirm });
		await script("Updated line", "", "Second line");
		const path = join(audio, "narration-scene-2.wav");
		const bytes = await readFile(path);
		bytes[44] ^= 1;
		await writeFile(path, bytes);
		await expect(
			voice.prepare(input, { project, configuration }),
		).resolves.toMatchObject({
			overwrites: [
				{ path: "videos/intro/audio/narration-scene-0.wav" },
				{ path: "videos/intro/audio/narration-scene-2.wav" },
			],
		});
		await expect(
			voice.run({ ...input, maxCost: 100 }, { project, configuration }),
		).rejects.toMatchObject({
			code: "confirmation-required",
		});
		expect(fake.attempts).toBe(2);
		await voice.run(input, { project, configuration, confirm });
		expect(fake.attempts).toBe(4);
		expect(confirm).toHaveBeenLastCalledWith(
			expect.stringContaining("narration-scene-2.wav"),
		);
	});

	it("quotes a replacement when cached metadata has no reported usage", async () => {
		await script("First line");
		const fake = new FakeSpeechSynthesizer();
		const voice = composeVoice(fake);
		const scope = { project, configuration, confirm: async () => true };
		await voice.run(input, scope);
		const path = join(audio, "narration-scene-0.json");
		const metadata = JSON.parse(await readFile(path, "utf8"));
		metadata.usage.units = {};
		await writeFile(path, JSON.stringify(metadata));
		await expect(
			voice.run({ ...input, estimateOnly: true }, scope),
		).resolves.toEqual({ estimate: 20 });
		expect(fake.attempts).toBe(1);
	});

	it("refuses an escaped audio directory before any paid call", async () => {
		const fake = new FakeSpeechSynthesizer();
		await symlink(root, audio, "dir");
		await expect(
			composeVoice(fake).run(input, {
				project,
				configuration,
				confirm: async () => true,
			}),
		).rejects.toMatchObject({ code: "forbidden" });
		expect(fake.attempts).toBe(0);
	});

	it("keeps an uncertain claim, releases the remaining batch, and strips provider errors", async () => {
		const canary = randomUUID();
		const fake = new FakeSpeechSynthesizer(() => {
			throw new Error(canary);
		});
		const voice = composeVoice(fake);
		const scope = { project, configuration, confirm: async () => true };
		const error = await voice
			.run(input, scope)
			.catch((failure: unknown) => failure);
		expect(error).toMatchObject({ code: "provider-outcome-uncertain" });
		expect(String(error)).not.toContain(canary);
		const state = await composeSpending(project, configuration).costs.execute();
		expect(state).toMatchObject({
			total: 0,
			reserved: 20,
			openCalls: [{ status: "uncertain" }],
		});
		await expect(voice.run(input, scope)).rejects.toMatchObject({
			code: "conflict",
		});
		expect(fake.attempts).toBe(1);
		const [batch] = await readdir(join(project, ".mds/paid-calls"));
		const [claim] = await readdir(join(project, ".mds/paid-calls", batch));
		expect(
			await readFile(join(project, ".mds/paid-calls", batch, claim), "utf8"),
		).not.toContain(canary);
		await expect(readdir(audio)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("recovers a complete clip and settles its recorded cost after the owner dies", async () => {
		await script("First line");
		const fake = new FakeSpeechSynthesizer();
		const voice = composeVoice(fake);
		const scope = { project, configuration, confirm: async () => true };
		await voice.run(input, scope);
		const path = join(project, ".mds/costs.jsonl");
		const line = JSON.parse(await readFile(path, "utf8"));
		await rm(path);
		const batch = join(project, ".mds/paid-calls", line.callId);
		await mkdir(batch, { recursive: true });
		await writeFile(
			join(batch, line.generationKey),
			JSON.stringify({
				...line,
				status: "started",
				owner: {
					host: hostname().replace(/[^\w.-]/g, "-"),
					pid: 2_147_483_647,
					runId: randomUUID(),
				},
			}),
		);
		expect(await voice.run(input, scope)).toMatchObject({ estimate: 0 });
		expect(
			await composeSpending(project, configuration).costs.execute(),
		).toMatchObject({
			total: 10,
			reserved: 0,
			openCalls: [],
		});
		expect(fake.attempts).toBe(1);
	});

	it("settles reported usage when a provider finishes without a playable clip", async () => {
		await script("First line");
		const fake = new FakeSpeechSynthesizer(() => ({
			kind: "incomplete",
			usage: { units: { outputTokens: 2 }, cost: cost(8) },
		}));
		await expect(
			composeVoice(fake).run(input, {
				project,
				configuration,
				confirm: async () => true,
			}),
		).rejects.toMatchObject({ code: "provider-failed" });
		expect(
			await composeSpending(project, configuration).costs.execute(),
		).toMatchObject({
			total: 8,
			reserved: 0,
			openCalls: [],
		});
		await expect(readdir(audio)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("requires a fresh quote if narration changes while the terminal prompt is open", async () => {
		const fake = new FakeSpeechSynthesizer();
		await expect(
			composeVoice(fake).run(input, {
				project,
				configuration,
				confirm: async () => {
					await script("Changed");
					return true;
				},
			}),
		).rejects.toMatchObject({ code: "conflict" });
		expect(fake.attempts).toBe(0);
	});

	it("names the missing OpenAI credential and releases the budget for a rejected call", async () => {
		await script("First line");
		const fake = new FakeSpeechSynthesizer(() => ({ kind: "missing-key" }));
		await expect(
			composeVoice(fake).run(input, {
				project,
				configuration,
				confirm: async () => true,
			}),
		).rejects.toMatchObject({
			code: "provider-failed",
			message: expect.stringContaining("OPENAI_API_KEY"),
		});
		expect(
			await composeSpending(project, configuration).costs.execute(),
		).toMatchObject({
			total: 0,
			reserved: 0,
			openCalls: [],
		});
	});

	it("exposes the voice flags and project-relative output via the CLI", async () => {
		await script("");
		const output = { log: vi.fn(), error: vi.fn() };
		expect(
			await runCli(["voice", "intro", "--estimate-only", "--json"], output, {
				project,
				configuration,
			}),
		).toBe(0);
		expect(output.log).toHaveBeenCalledWith('{"estimate":0}');
		expect(
			await runCli(["voice", "intro", "--max-cost=invalid"], output, {
				project,
				configuration,
			}),
		).toBe(2);
	});
});
