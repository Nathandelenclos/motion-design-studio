import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import {
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rename,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GenerateNarrationUseCase } from "../narration/index.js";
import { cost } from "../shared/index.js";
import { runCli } from "../cli/run.js";
import { elevenLabsSpeechFixture, elevenLabsWaveBase64 } from "../../test/fixtures/elevenlabs.js";
import {
	FakeSpeechSynthesizer,
	oneSecondWav,
} from "../../test/fixtures/fake-speech-synthesizer.js";
import { localWordAligner, openAiFixture } from "../../test/fixtures/word-aligners.js";
import { openAiSpeechFixture } from "../../test/fixtures/openai-realtime.js";
import {
	commands,
	composeSpending,
	composeStudio,
	composeVoice,
	composeVoiceAlign,
	prepareVideoCompositions,
	readPaidCall,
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

function timedHelloFixture() {
	return elevenLabsSpeechFixture(async () => Response.json({
		audio_base64: elevenLabsWaveBase64(),
		alignment: {
			characters: [..."Hello"],
			character_start_times_seconds: [0, 0.1, 0.2, 0.3, 0.4],
			character_end_times_seconds: [0.1, 0.2, 0.3, 0.4, 0.5],
		},
	}, { headers: { "character-cost": "5" } }));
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
	vi.restoreAllMocks();
	await rm(root, { force: true, recursive: true });
});

describe("voice command", () => {
	it("invalidates only the voice, captions and timing of the edited scene", async () => {
		const fixture = elevenLabsSpeechFixture(async () => Response.json({
			audio_base64: elevenLabsWaveBase64(),
			alignment: {
				characters: [..."Hi"],
				character_start_times_seconds: [0, 0.1],
				character_end_times_seconds: [0.1, 0.2],
			},
		}, { headers: { "character-cost": "2" } }));
		const elevenlabsVoice = "6WwXjDDEMyNmFG95zycZ";
		await script("Hi", "Hi");
		await composeVoice(undefined, fixture.open).run({ ...input, elevenlabsVoice }, {
			project, configuration, confirm: async () => true,
		});
		const readStatus = () => commands.status.run(input, { projectRoot: project });
		const before = await readStatus();
		await script("New narration", "Hi");
		const after = await readStatus();
		expect(after.steps.filter((step) => !before.steps.some((original) =>
			original.step === step.step && original.sceneId === step.sceneId &&
			original.state === step.state))).toEqual(
			["voice", "captions", "timing"].map((step) => ({
				step, sceneId: "scene-0", state: "stale", reason: "The scene's narration changed.",
				nextCommand: ["voice", "intro", "--scene", "scene-0", "--estimate-only", "--elevenlabs-voice", elevenlabsVoice],
			})),
		);
		expect(after.steps).toEqual(expect.arrayContaining(
			["voice", "captions", "timing"].map((step) =>
				expect.objectContaining({ step, sceneId: "scene-1", state: "fresh" })),
		));
		expect(fixture.fetcher).toHaveBeenCalledTimes(1);
	});

	it("selects ElevenLabs for the whole video or one scene and preserves cached timings", async () => {
		const eldrin = "6WwXjDDEMyNmFG95zycZ";
		const talia = "OZ0L6eISlOejga3XjDFt";
		const wordTimings = [{ word: "Hello", startSeconds: 0, endSeconds: 0.5 }];
		const { canary, fetcher, open } = timedHelloFixture();
		const voice = composeVoice(undefined, open);
		const scope = { project, configuration, confirm: async () => true };
		await script("Hello", "Hello");
		await voice.run({ ...input, elevenlabsVoice: eldrin, sceneId: "scene-0" }, scope);
		await expect(readFile(join(audio, "narration-scene-1.json"))).rejects.toMatchObject({ code: "ENOENT" });
		await expect(voice.run({ ...input, elevenlabsVoice: eldrin }, scope)).resolves.toMatchObject({ estimate: 0 });
		expect(fetcher).toHaveBeenCalledTimes(1);
		await voice.run({ ...input, elevenlabsVoice: talia, sceneId: "scene-1" }, scope);
		expect(fetcher).toHaveBeenCalledTimes(2);
		for (const [scene, voiceId] of [eldrin, talia].entries()) {
			const raw = await readFile(join(audio, `narration-scene-${scene}.json`), "utf8");
			expect(raw.includes(canary)).toBe(false);
			const metadata = JSON.parse(raw);
			expect(metadata).toMatchObject({ provider: "elevenlabs", request: { voiceId }, wordTimings });
		}
		const ledger = await composeSpending(project, configuration).costs.execute();
		expect(ledger).toMatchObject({ total: 800, reserved: 0, openCalls: [] });
		const ledgerFile = await readFile(join(project, ".mds/costs.jsonl"), "utf8");
		expect(ledgerFile.includes(canary)).toBe(false);
		expect(ledgerFile.trim().split("\n").map((line) => JSON.parse(line).usage.credits)).toEqual([5, 5]);
	});

	async function generateTimedScenes() {
		const voice = composeVoice(undefined, timedHelloFixture().open);
		await script("Hello", "Hello");
		await voice.run({ ...input, elevenlabsVoice: "6WwXjDDEMyNmFG95zycZ" }, {
			project, configuration, confirm: async () => true,
		});
	}

	it("keeps the entire narration clip when its last word ends early", async () => {
		await generateTimedScenes();
		expect(await prepareVideoCompositions({ projectDirectory: project })).toMatchObject({
			videos: [{
				durationInFrames: 60,
				narration: [
					{ startFrame: 0, durationInFrames: 30 },
					{ startFrame: 30, durationInFrames: 30 },
				],
				captions: [
					{ text: "Hello", startSeconds: 0, endSeconds: 0.5 },
					{ text: "Hello", startSeconds: 1, endSeconds: 1.5 },
				],
			}],
		});
	});

	it("estimates word timings from the script after the scene's narration changes", async () => {
		await generateTimedScenes();
		await script("Hello", "New line");
		expect(await prepareVideoCompositions({ projectDirectory: project })).toMatchObject({
			videos: [{
				narration: [{ sceneId: "scene-0" }],
				scenes: [{ id: "scene-0" }, {
					from: 30,
					durationInFrames: 60,
					wordTimings: [
						{ word: "New", startSeconds: 0, endSeconds: 1 },
						{ word: "line", startSeconds: 1, endSeconds: 2 },
					],
				}],
				warnings: [expect.stringContaining("the script target")],
			}],
		});
	});

	it("reports captions as stale when a synthesized clip has no alignment", async () => {
		await script("First line");
		await composeSpending(project, configuration).grant.execute(1000);
		await composeVoice(new FakeSpeechSynthesizer()).run({ ...input, maxCost: 42 }, { project, configuration });
		const status = await commands.status.run(input, { projectRoot: project });
		expect(status.steps.find(({ step }) => step === "captions")).toMatchObject({
			state: "stale", reason: "The current audio has no verified alignment. Captions use estimated timings.",
			nextCommand: ["voice-align", "intro", "--scene=scene-0", "--estimate-only"],
		});
	});

	it.each(["incorrect", "missing"])("reuses paid audio when the sidecar timings are %s", async (timings) => {
		const fixture = elevenLabsSpeechFixture(async () => Response.json({
			audio_base64: elevenLabsWaveBase64(),
			alignment: {
				characters: [..."Hi"],
				character_start_times_seconds: [0, 0.1],
				character_end_times_seconds: [0.1, 0.2],
			},
		}, { headers: { "character-cost": "2" } }));
		const voice = composeVoice(undefined, fixture.open);
		const options = { ...input, elevenlabsVoice: "6WwXjDDEMyNmFG95zycZ" };
		const scope = { project, configuration, confirm: async () => true };
		await script("Hi");
		await voice.run(options, scope);
		const sidecar = join(audio, "narration-scene-0.json");
		const metadata = JSON.parse(await readFile(sidecar, "utf8"));
		if (timings === "missing") delete metadata.wordTimings;
		else metadata.wordTimings[0].word = "Bye";
		await writeFile(sidecar, JSON.stringify(metadata));
		await expect(voice.run(options, scope)).resolves.toMatchObject({
			estimate: 0,
			result: { clips: [{ sceneId: "scene-0", timingWarning: "unavailable" }] },
		});
		expect(fixture.fetcher).toHaveBeenCalledTimes(1);
	});

	it("reuses a paid WAV when ElevenLabs omits alignment", async () => {
		const fixture = elevenLabsSpeechFixture(async () => Response.json({
			audio_base64: elevenLabsWaveBase64(),
		}, { headers: { "character-cost": "2" } }));
		const voice = composeVoice(undefined, fixture.open);
		const options = { ...input, elevenlabsVoice: "6WwXjDDEMyNmFG95zycZ" };
		const scope = { project, configuration, confirm: async () => true };
		await script("Hi");

		await expect(voice.run(options, scope)).resolves.toMatchObject({
			estimate: 160,
			result: { clips: [{ timingWarning: "unavailable" }] },
		});
		expect((await readFile(join(audio, "narration-scene-0.wav"))).toString("base64"))
			.toBe(elevenLabsWaveBase64());
		await expect(voice.run(options, scope)).resolves.toMatchObject({
			estimate: 0,
			result: { clips: [{ timingWarning: "unavailable" }] },
		});
		expect(fixture.fetcher).toHaveBeenCalledTimes(1);
		const lines = (await readFile(join(project, ".mds/costs.jsonl"), "utf8")).trim().split("\n");
		expect(lines.map((line) => JSON.parse(line))).toMatchObject([
			{ outcome: "succeeded", actualCost: 160 },
		]);
	});

	it("reuses a matching scene completed by another run during confirmation", async () => {
		const fixture = elevenLabsSpeechFixture(async () => Response.json({
			audio_base64: elevenLabsWaveBase64(),
			alignment: null,
		}, { headers: { "character-cost": "2" } }));
		const voice = composeVoice(undefined, fixture.open);
		const options = { ...input, elevenlabsVoice: "6WwXjDDEMyNmFG95zycZ" };
		await script("Hi", "Hi");

		const result = await voice.run({ ...options, sceneId: "scene-1" }, {
			project,
			configuration,
			confirm: async () => {
				await voice.run({ ...options, sceneId: "scene-0" }, {
					project, configuration, confirm: async () => true,
				});
				return true;
			},
		});
		expect(fixture.fetcher).toHaveBeenCalledTimes(1);
		expect(result.result?.clips).toMatchObject([{ sceneId: "scene-1", startSeconds: 1 }]);
		const first = JSON.parse(await readFile(join(audio, "narration-scene-0.json"), "utf8"));
		const second = JSON.parse(await readFile(join(audio, "narration-scene-1.json"), "utf8"));
		expect(second).toEqual(first);
		const lines = (await readFile(join(project, ".mds/costs.jsonl"), "utf8")).trim().split("\n");
		expect(lines.map((line) => JSON.parse(line))).toMatchObject([
			{ outcome: "succeeded", actualCost: 160, callId: first.callId },
		]);
		expect(await composeSpending(project, configuration).costs.execute())
			.toMatchObject({ total: 160, reserved: 0, openCalls: [] });
	});

	it("rejects oversized ElevenLabs narration before reserving any scene", async () => {
		const fixture = elevenLabsSpeechFixture(vi.fn());
		const voice = composeVoice(undefined, fixture.open);
		await script("Hi", "字".repeat(2_001));
		await expect(voice.run({ ...input, elevenlabsVoice: "6WwXjDDEMyNmFG95zycZ" }, {
			project, configuration, confirm: async () => true,
		})).rejects.toMatchObject({ code: "invalid-input" });
		expect(fixture.key).not.toHaveBeenCalled();
		expect(fixture.fetcher).not.toHaveBeenCalled();
		await expect(readdir(join(project, ".mds/paid-calls"))).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("publishes and settles a paid WAV with unusable timings and reported credits above the character count", async () => {
		const fixture = elevenLabsSpeechFixture(async () => Response.json({
			audio_base64: elevenLabsWaveBase64(),
			alignment: null,
		}, { headers: { "character-cost": "3" } }));
		const voice = composeVoice(undefined, fixture.open);
		vi.spyOn(commands.voice, "run").mockImplementation(voice.run);
		const output = { log: vi.fn(), error: vi.fn() };
		const terminal = { stdinIsTTY: true, stdoutIsTTY: true, confirm: async () => true };
		await script("Hi");
		expect(await runCli(
			["voice", "intro", "--elevenlabs-voice", "6WwXjDDEMyNmFG95zycZ"],
			output, { project, configuration, terminal },
		)).toBe(0);
		expect(output.error).toHaveBeenCalledExactlyOnceWith(
			"Warning: word timings unavailable for videos/intro/audio/narration-scene-0.wav.",
		);
		const metadata = JSON.parse(await readFile(join(audio, "narration-scene-0.json"), "utf8"));
		expect(metadata).toMatchObject({ wordTimings: [], timingWarning: "unavailable" });
		const entry = JSON.parse(await readFile(join(project, ".mds/costs.jsonl"), "utf8"));
		expect(entry).toMatchObject({ outcome: "succeeded", actualCost: 160, usage: { credits: 3 } });
	});

	it("keeps an uncertain ElevenLabs claim without writing a clip or the echoed credential", async () => {
		const fixture = elevenLabsSpeechFixture(async (_url, init) => {
			const canary = new Headers(init?.headers).get("xi-api-key") ?? "";
			return Response.json({ detail: canary }, { status: 500, headers: { "x-trace-id": canary } });
		});
		const voice = composeVoice(undefined, fixture.open);
		await script("Hi");
		const failure = await voice.run({ ...input, elevenlabsVoice: "6WwXjDDEMyNmFG95zycZ" }, {
			project, configuration, confirm: async () => true,
		}).catch((error: unknown) => error);
		expect(failure).toMatchObject({ code: "provider-outcome-uncertain" });
		expect(String(failure).includes(fixture.canary)).toBe(false);
		const folder = join(project, ".mds/paid-calls");
		const [batch] = await readdir(folder);
		const [claim] = await readdir(join(folder, batch));
		const raw = await readFile(join(folder, batch, claim), "utf8");
		expect(raw.includes(fixture.canary)).toBe(false);
		expect(JSON.parse(raw)).toMatchObject({ status: "uncertain", estimate: 160 });
		await expect(readdir(audio)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("passes the ElevenLabs voice and scene options from the CLI into the quote", async () => {
		const output = { log: vi.fn(), error: vi.fn() };
		const status = await runCli(
			["voice", "intro", "--elevenlabs-voice", "6WwXjDDEMyNmFG95zycZ", "--scene", "scene-0", "--estimate-only", "--json"],
			output,
			{ project, configuration },
		);
		expect(status).toBe(0);
		expect(output.log).toHaveBeenCalledExactlyOnceWith('{"estimate":800}');
		expect(output.error).not.toHaveBeenCalled();
	});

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

	it("reports only changed recorded narration as stale without generating audio", async () => {
    const fake = new FakeSpeechSynthesizer();
    await composeSpending(project, configuration).grant.execute(1000);
    await composeVoice(fake).run({ ...input, maxCost: 42 }, { project, configuration });
    const { commands } = composeStudio(project, configuration, vi.fn());
    const snapshot = await commands["studio-script"].run(input);
    expect(snapshot.scenes.map(({ stale }) => stale)).toEqual([false, false, false]);
    const artifact = join(audio, "narration-scene-0.wav");
    const before = await readFile(artifact);

    await commands["script-write"].run({
      ...input, sceneId: "scene-0", narration: "", intent: "Silent",
      expectedRevision: snapshot.revision,
    });
    const updated = await commands["studio-script"].run(input);
    expect(updated.scenes.map(({ stale }) => stale)).toEqual([true, false, false]);
    expect(await readFile(artifact)).toEqual(before);
    expect(fake.attempts).toBe(2);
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

	it("keeps the settlement storage error as the cause of uncertain billing", async () => {
		await script("First line");
		const ledger = join(project, ".mds/costs.jsonl");
		const fake = new FakeSpeechSynthesizer(async () => {
			await mkdir(ledger);
			throw new Error("Uncertain outcome");
		});
		const spending = composeSpending(project, configuration);
		try {
			await expect(composeVoice(fake).run(input, {
				project, configuration, confirm: async () => true,
			})).rejects.toMatchObject({
				code: "provider-outcome-uncertain",
				cause: { cause: { code: "internal" } },
			});
		} finally {
			await rm(ledger, { recursive: true, force: true });
		}
		await vi.waitFor(async () => {
			expect((await spending.costs.execute()).openCalls).toMatchObject([{ status: "uncertain" }]);
		}, { timeout: 4_000 });
	});

	it("pays once for repeated lines and reuses their clips after renaming the video folder", async () => {
		await script("First line", "First line");
		const fake = new FakeSpeechSynthesizer();
		const voice = composeVoice(fake);
		const scope = { project, configuration, confirm: async () => true };
		await expect(voice.run(input, scope)).resolves.toMatchObject({
			estimate: 20,
			result: {
				clips: [
					{ sceneId: "scene-0", startSeconds: 0 },
					{ sceneId: "scene-1", startSeconds: 1 },
				],
			},
		});
		await rm(join(audio, "narration-scene-1.wav"));
		await rm(join(audio, "narration-scene-1.json"));
		await expect(voice.run(input, scope)).resolves.toMatchObject({
			estimate: 0,
			result: { clips: [{ sceneId: "scene-0" }, { sceneId: "scene-1" }] },
		});
		await rename(
			join(project, "videos/intro"),
			join(project, "videos/renamed"),
		);
		await expect(
			voice.run({ videoSlug: "renamed" }, scope),
		).resolves.toMatchObject({
			estimate: 0,
			result: {
				clips: [
					{ path: "videos/renamed/audio/narration-scene-0.wav" },
					{ sceneId: "scene-1" },
				],
			},
		});
		expect(fake.attempts).toBe(1);
	});

	it("keeps the transport canaries out of CLI JSON, errors, claims, ledger and project files", async () => {
		await script("First line");
		await writeFile(
			join(project, "motion.json"),
			'{"budget":{"usdMicros":1000000}}',
		);
		const success = openAiSpeechFixture();
		const uncertain = openAiSpeechFixture({ receipt: undefined });
		const output = { log: vi.fn(), error: vi.fn() };
		const scope = {
			project,
			configuration,
			terminal: {
				stdinIsTTY: true,
				stdoutIsTTY: true,
				confirm: async () => true,
			},
		};
		const cli = vi
			.spyOn(commands.voice, "run")
			.mockImplementation(composeVoice(success.synthesizer).run);
		expect(await runCli(["voice", "intro", "--json"], output, scope)).toBe(0);
		await script("Second line");
		cli.mockImplementation(composeVoice(uncertain.synthesizer).run);
		expect(await runCli(["voice", "intro", "--json"], output, scope)).toBe(1);
		expect(output.error).toHaveBeenCalledWith(
			expect.stringContaining("provider-outcome-uncertain"),
		);
		const ledger = join(project, ".mds/costs.jsonl");
		expect(JSON.parse(await readFile(ledger, "utf8"))).toMatchObject({
			actualCost: 50,
			outcome: "succeeded",
		});
		expect(
			(await composeSpending(project, configuration).costs.execute()).openCalls,
		).toHaveLength(1);
		for (const fixture of [success, uncertain]) {
			expect(fixture.handshakes[0].headers.Authorization).toBe(
				`Bearer ${fixture.canary}`,
			);
			expect(
				JSON.stringify([output.log.mock.calls, output.error.mock.calls]),
			).not.toContain(fixture.canary);
			for (const path of await readdir(project, {
				recursive: true,
				withFileTypes: true,
			})) {
				if (path.isFile()) {
					expect(
						(await readFile(join(path.parentPath, path.name))).includes(
							fixture.canary,
						),
					).toBe(false);
				}
			}
		}
	});

	it("ignores an MCP confirmation and asks for a real grant", async () => {
		const fake = new FakeSpeechSynthesizer();
		const confirm = vi.fn(async () => true);
		await expect(
			composeVoice(fake).run(
				{ ...input, maxCost: 42 },
				{
					project,
					configuration,
					entryPoint: "mcp",
					confirm,
				},
			),
		).rejects.toMatchObject({ code: "confirmation-required" });
		expect(confirm).not.toHaveBeenCalled();
		expect(fake.attempts).toBe(0);
	});

	it("requires an actual terminal before the studio can replace a clip", async () => {
		await script("First line");
		const fake = new FakeSpeechSynthesizer();
		const voice = composeVoice(fake);
		await voice.run(input, {
			project,
			configuration,
			confirm: async () => true,
		});
		await script("Changed line");
		const confirm = vi.fn(async () => true);
		await expect(
			voice.run(input, {
				project,
				configuration,
				entryPoint: "studio",
				confirm,
			}),
		).rejects.toMatchObject({ code: "confirmation-required" });
		expect(confirm).not.toHaveBeenCalled();
		expect(fake.attempts).toBe(1);
	});

	it("asks before replacing both narration files in the CLI", async () => {
		await script("First line");
		const fake = new FakeSpeechSynthesizer();
		const voice = composeVoice(fake);
		const scope = { project, configuration };
		await voice.run(input, { ...scope, confirm: async () => true });
		const metadata = join(audio, "narration-scene-0.json");
		const first = await readFile(metadata, "utf8");
		await script("Changed line");
		vi.spyOn(commands.voice, "run").mockImplementation(voice.run);
		const confirm = vi.fn(async () => true);
		const output = { log: vi.fn(), error: vi.fn() };
		const terminal = { stdinIsTTY: true, stdoutIsTTY: true, confirm };
		expect(await runCli(["voice", "intro", "--json"], output, { ...scope, terminal })).toBe(0);
		expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(
			/Replace videos\/intro\/audio\/narration-scene-0\.wav, videos\/intro\/audio\/narration-scene-0\.json/,
		));
		expect(await readFile(metadata, "utf8")).not.toBe(first);
		expect(fake.attempts).toBe(2);
	});

	it("preserves uncertain billing and attempts every release when storage fails", async () => {
		await script("First", "Other", "Third", "Final");
		const spending = composeSpending(project, configuration);
		const release = Object.getPrototypeOf(spending.release) as Pick<typeof spending.release, "execute">;
		const first = new Error("First release could not write to storage.");
		const second = new Error("Second release could not write to storage.");
		const attempts = vi.spyOn(release, "execute").mockRejectedValueOnce(first).mockRejectedValueOnce(second);
		const fake = new FakeSpeechSynthesizer(() => ({ kind: "uncertain" }));
		await expect(composeVoice(fake).run(input, {
			project, configuration, confirm: async () => true,
		})).rejects.toMatchObject({
			code: "provider-outcome-uncertain",
			cause: { cause: expect.objectContaining({ errors: [first, second] }) },
		});
		expect(attempts).toHaveBeenCalledTimes(3);
		expect(fake.attempts).toBe(1);
		expect(await spending.costs.execute()).toMatchObject({
			reserved: 30,
			openCalls: expect.arrayContaining([expect.objectContaining({ status: "uncertain" })]),
		});
	});

	it.each(["quote", "result"] as const)("rejects an unsafe Studio %s at the catalog boundary", async (surface) => {
		const execute = GenerateNarrationUseCase.prototype.execute;
		vi.spyOn(GenerateNarrationUseCase.prototype, "execute").mockImplementationOnce(async function (
			this: GenerateNarrationUseCase, request, scope,
		) {
			const result = await execute.call(this, request, scope);
			return surface === "quote" ? { ...result, providerPayload: "fixture-provider-payload" } : {
				...result, result: { clips: [{ sceneId: "scene-0", path: join(audio, "narration-scene-0.wav"), startSeconds: 0, durationSeconds: 1 }] },
			};
		});
		if (surface === "result") await script("");
		await expect(composeVoice(new FakeSpeechSynthesizer()).runStudio(
			{ ...input, estimateOnly: surface === "quote" }, { project, configuration },
		)).rejects.toMatchObject({ name: "ZodError" });
	});

	it.each(["unreachable", "refused-request", "quota-exhausted"] as const)(
		"settles a known %s before generation at zero and refunds the grant",
		async (kind) => {
			await script("First line");
			const spending = composeSpending(project, configuration);
			await spending.grant.execute(20);
			const fixture = new FakeSpeechSynthesizer(() => ({ kind }));
			const scope = { project, configuration };
			await expect(
				composeVoice(fixture).run({ ...input, maxCost: 20 }, scope),
			).rejects.toMatchObject({ code: "provider-failed" });
			expect(
				JSON.parse(await readFile(join(project, ".mds/costs.jsonl"), "utf8")),
			).toMatchObject({ outcome: kind, estimate: 20, actualCost: 0 });
			await expect(
				composeVoice(new FakeSpeechSynthesizer()).run(
					{ ...input, maxCost: 20 },
					scope,
				),
			).resolves.toMatchObject({ estimate: 20 });
		},
	);

	it("releases a consumed permit and restores the grant when cancellation precedes generation", async () => {
		await script("First line");
		const spending = composeSpending(project, configuration);
		await spending.grant.execute(20);
		const controller = new AbortController();
		const fake = new FakeSpeechSynthesizer(() => {
			controller.abort();
			return { kind: "cancelled" };
		});
		const scope = { project, configuration };
		await expect(
			composeVoice(fake).run(
				{ ...input, maxCost: 20 },
				{ ...scope, signal: controller.signal },
			),
		).rejects.toMatchObject({ code: "cancelled" });
		await expect(
			readFile(join(project, ".mds/costs.jsonl")),
		).rejects.toMatchObject({ code: "ENOENT" });
		await expect(
			composeVoice(new FakeSpeechSynthesizer()).run(
				{ ...input, maxCost: 20 },
				scope,
			),
		).resolves.toMatchObject({ estimate: 20 });
	});

	it.each([
		{ name: "cost overrun", amount: 25, audio: oneSecondWav() },
		{ name: "invalid audio", amount: 7, audio: new Uint8Array([0]) },
	])(
		"records the full charge for $name and discards the clip",
		async ({ amount, audio: bytes }) => {
			await script("First line");
			const fake = new FakeSpeechSynthesizer(() => ({
				kind: "succeeded",
				audio: bytes,
				usage: { units: { outputTokens: 2 }, cost: cost(amount) },
			}));
			await expect(
				composeVoice(fake).run(input, {
					project,
					configuration,
					confirm: async () => true,
				}),
			).rejects.toMatchObject({ code: "provider-failed" });
			await expect(readdir(audio)).rejects.toMatchObject({ code: "ENOENT" });
			expect(
				JSON.parse(await readFile(join(project, ".mds/costs.jsonl"), "utf8")),
			).toMatchObject({
				outcome: "refused-request",
				estimate: 20,
				actualCost: amount,
			});
			expect(
				await composeSpending(project, configuration).costs.execute(),
			).toMatchObject({
				total: amount,
				reserved: 0,
				openCalls: [],
			});
		},
	);

	it.each(["conflict", "check-failed"] as const)(
		"settles a charge when publication reports %s",
		async (code) => {
			await script("First line");
			const fake = new FakeSpeechSynthesizer(() => {
				if (code === "conflict") {
					mkdirSync(audio);
					writeFileSync(join(audio, "narration-scene-0.wav"), "another writer");
				} else {
					writeFileSync(audio, "blocks the intended audio directory");
				}
				return {
					kind: "succeeded",
					audio: oneSecondWav(),
					usage: { units: { outputTokens: 2 }, cost: cost(7) },
				};
			});
			await expect(
				composeVoice(fake).run(input, {
					project,
					configuration,
					confirm: async () => true,
				}),
			).rejects.toMatchObject({ code });
			expect(
				await composeSpending(project, configuration).costs.execute(),
			).toMatchObject({
				total: 7,
				reserved: 0,
				openCalls: [],
			});
		},
	);

	it.each(["complete", "incomplete", "overrun"] as const)(
		"recovers a dead owner's %s narration artifact without paying twice",
		async (scenario) => {
			await script("First line");
			const fake = new FakeSpeechSynthesizer();
			const voice = composeVoice(fake);
			const scope = { project, configuration, confirm: async () => true };
			await voice.run(input, scope);
			const path = join(project, ".mds/costs.jsonl");
			const line = JSON.parse(await readFile(path, "utf8"));
			await rm(path);
			if (scenario === "overrun") line.estimate = 7;
			if (scenario === "incomplete")
				await rm(join(audio, "narration-scene-0.json"));
			const request = readPaidCall(line);
			const [permit] = await composeSpending(project, configuration).reserve.execute(
				[request],
				{ kind: "confirmed", maxCost: request.estimate },
			);
			await permit.consume();
			if (scenario !== "incomplete") {
				const metadataPath = join(audio, "narration-scene-0.json");
				const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
				await writeFile(metadataPath, JSON.stringify({ ...metadata, callId: permit.callId }));
			}
			vi.spyOn(process, "kill").mockImplementationOnce(() => {
				throw Object.assign(new Error("No such process."), { code: "ESRCH" });
			});

			if (scenario === "incomplete") {
				await expect(voice.run(input, scope)).rejects.toMatchObject({
					code: "conflict",
				});
				expect(
					await composeSpending(project, configuration).costs.execute(),
				).toMatchObject({
					total: 0,
					reserved: 20,
					openCalls: [{ status: "uncertain" }],
				});
			} else {
				if (scenario === "overrun") {
					await expect(voice.run(input, scope)).rejects.toMatchObject({
						code: "provider-failed",
					});
				} else
					await expect(voice.run(input, scope)).resolves.toMatchObject({
						estimate: 0,
					});
				expect(
					await composeSpending(project, configuration).costs.execute(),
				).toMatchObject({
					total: 10,
					reserved: 0,
					openCalls: [],
				});
				expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({
					outcome: scenario === "overrun" ? "refused-request" : "succeeded",
					actualCost: 10,
				});
			}
			expect(fake.attempts).toBe(1);
		},
	);

	it("settles reported usage when a provider finishes without a playable clip", async () => {
		await script("First line");
		const fake = new FakeSpeechSynthesizer(() => ({
			kind: "refused-request",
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

describe("voice-align command", () => {
	async function importedNarration(...lines: string[]) {
		await script(...lines);
		await mkdir(audio, { recursive: true });
		for (const index of lines.keys()) await writeFile(join(audio, `narration-scene-${index}.wav`), oneSecondWav());
	}

	it("quotes each distinct audio once without a write or provider call", async () => {
		await importedNarration("Hello", "HELLO!");
		const { fetcher, aligner } = openAiFixture();
		const command = composeVoiceAlign(() => aligner);
		const scope = { project, configuration };
		const request = { ...input, openai: true };
		await expect(command.prepare(request, scope)).resolves.toEqual({ estimate: 100, overwrites: [] });
		await expect(command.run({ ...request, estimateOnly: true }, scope)).resolves.toEqual({ estimate: 100 });
		await expect(readdir(join(project, ".mds"))).rejects.toMatchObject({ code: "ENOENT" });
		expect(fetcher).not.toHaveBeenCalled();
	});

	it.each([99, 100])("denies an inadequate paid authorization with ceiling %s", async (maxCost) => {
		await importedNarration("Hello");
		const { fetcher, aligner } = openAiFixture();
		const command = composeVoiceAlign(() => aligner);
		await expect(command.run({ ...input, openai: true, maxCost }, { project, configuration }))
			.rejects.toMatchObject({ code: "confirmation-required" });
		expect(fetcher).not.toHaveBeenCalled();
	});

	it("settles one transcription for duplicate audio and reuses it on a later run", async () => {
		await importedNarration("Hello", "HELLO!");
		const { fetcher, aligner } = openAiFixture(undefined, async () => Response.json({
			usage: { type: "duration", seconds: 0.6 },
			words: [{ word: "hello", start: 0.1, end: 0.6 }],
		}));
		const command = composeVoiceAlign(() => aligner);
		const scope = { project, configuration };
		const request = { ...input, openai: true };
		await composeSpending(project, configuration).grant.execute(1000);
		await expect(command.run({ ...request, maxCost: 100 }, scope)).resolves.toMatchObject({
			estimate: 100, result: { clips: [{ usedFallback: false }, { usedFallback: false }] },
		});
		await expect(command.run(request, scope)).resolves.toMatchObject({ estimate: 0 });
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(await composeSpending(project, configuration).costs.execute()).toMatchObject({ total: 60, reserved: 0, openCalls: [] });
		const ledger = JSON.parse(await readFile(join(project, ".mds/costs.jsonl"), "utf8"));
		expect(ledger).toMatchObject({ command: "voice-align", port: "word-aligner", actualCost: 60, usage: { seconds: 0.6 } });
		expect(await prepareVideoCompositions({ projectDirectory: project })).toMatchObject({
			videos: [{ scenes: [
				{ wordTimings: [{ word: "Hello", startSeconds: 0.1, endSeconds: 0.6 }] },
				{ wordTimings: [{ word: "HELLO", startSeconds: 0.1, endSeconds: 0.6 }] },
			] }],
		});
	});

	it("opens a fresh clone with its paid timing receipt and no local spending state", async () => {
		await importedNarration("Hello");
		const { aligner, fetcher } = openAiFixture();
		const command = composeVoiceAlign(() => aligner);
		await command.run({ ...input, openai: true, maxCost: 100 }, {
			project, configuration, confirm: async () => true,
		});
		await writeFile(join(project, ".gitignore"), ".mds/*\n!.mds/costs.jsonl\n");
		const git = (...args: string[]) => execFileSync("git", args, { cwd: project, stdio: "pipe" });
		git("init", "--quiet");
		git("add", ".");
		git("-c", "user.name=Test", "-c", "user.email=test@example.com",
			"-c", "commit.gpgsign=false", "-c", `core.hooksPath=${join(root, "no-hooks")}`,
			"commit", "--quiet", "-m", "Record narration and timings");
		const clone = join(root, "clone");
		git("clone", "--quiet", "--no-local", project, clone);
		expect(await readdir(join(clone, ".mds"))).toEqual(["costs.jsonl"]);
		await expect(prepareVideoCompositions({ projectDirectory: clone })).resolves.toMatchObject({
			videos: [{ scenes: [{ wordTimings: [{ word: "Hello", startSeconds: 0.1, endSeconds: 0.6 }] }] }],
		});
		await expect(command.run({ ...input, openai: true }, { project: clone, configuration }))
			.resolves.toMatchObject({ estimate: 0 });
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it("reuses a paid receipt in a second video with the same audio", async () => {
		await importedNarration("Hello");
		const { aligner, fetcher } = openAiFixture();
		const command = composeVoiceAlign(() => aligner);
		const scope = { project, configuration, confirm: async () => true };
		await command.run({ ...input, openai: true, maxCost: 100 }, scope);
		await mkdir(join(project, "videos/second/audio"), { recursive: true });
		await writeFile(join(project, "videos/second/audio/narration-scene-0.wav"), oneSecondWav());
		for (const name of ["script.json", "video.json"]) {
			await writeFile(join(project, "videos/second", name), await readFile(join(project, "videos/intro", name)));
		}
		await expect(command.run({ videoSlug: "second", openai: true }, scope)).resolves.toMatchObject({ estimate: 0 });
		expect(fetcher).toHaveBeenCalledTimes(2);
		expect(await readdir(join(project, "videos/second/audio/word-alignments"))).toHaveLength(1);
	});

	it("requires an explicit terminal confirmation to rebill when a paid receipt is missing", async () => {
		await importedNarration("Hello");
		const { aligner, fetcher } = openAiFixture();
		const command = composeVoiceAlign(() => aligner);
		const request = { ...input, openai: true, maxCost: 100 };
		const confirm = vi.fn(async () => true);
		await command.run(request, { project, configuration, confirm });
		await rm(join(audio, "word-alignments"), { recursive: true });
		await expect(command.run(request, { project, configuration, confirm })).rejects.toMatchObject({
			code: "conflict", message: expect.stringContaining("--rebill"),
		});
		await expect(command.run({ ...request, rebill: true }, { project, configuration })).rejects.toMatchObject({
			code: "confirmation-required",
		});
		expect(fetcher).toHaveBeenCalledTimes(2);
		await command.run({ ...request, rebill: true }, { project, configuration, confirm });
		expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("bill again"));
		expect(fetcher).toHaveBeenCalledTimes(4);
		expect(await composeSpending(project, configuration).costs.execute()).toMatchObject({ total: 200 });
	});

	it.each([
		{ words: [] }, { words: [{ word: "hello", start: 0.6, end: 0.1 }] },
		{ words: [{ word: "...", start: 0.1, end: 0.6 }] },
		{ words: [{ word: "hello", start: 1.1, end: 1.2 }] },
	])(
		"settles billed usage without caching invalid OpenAI words", async ({ words }) => {
			await importedNarration("Hello");
			const { aligner } = openAiFixture(undefined, async () => Response.json({
				usage: { type: "duration", seconds: 1 }, words,
			}));
			const command = composeVoiceAlign(() => aligner);
			await expect(command.run({ ...input, openai: true, maxCost: 100 }, {
				project, configuration, confirm: async () => true,
			})).rejects.toMatchObject({ code: "provider-failed", message: expect.stringContaining("--rebill") });
			await expect(readdir(join(audio, "word-alignments"))).rejects.toMatchObject({ code: "ENOENT" });
			expect(await composeSpending(project, configuration).costs.execute()).toMatchObject({ total: 100, reserved: 0 });
		},
	);

	it("keeps usable words when a paid transcription contains a malformed word", async () => {
		await importedNarration("Hello");
		const { aligner, fetcher } = openAiFixture(undefined, async () => Response.json({
			usage: { type: "duration", seconds: 1 },
			words: [{ word: "--", start: 0.1, end: 0.1 }, { word: "hello", start: 0.1, end: 0.6 }],
		}));
		const command = composeVoiceAlign(() => aligner);
		const request = { ...input, openai: true, maxCost: 100 };
		const scope = { project, configuration, confirm: async () => true };
		await expect(command.run(request, scope)).resolves.toMatchObject({
			result: { clips: [{ wordTimings: [{ word: "Hello", startSeconds: 0.1, endSeconds: 0.6 }] }] },
		});
		await expect(command.run(request, scope)).resolves.toMatchObject({ estimate: 0 });
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it("reports charges above the quote even if OpenAI returns no words", async () => {
		await importedNarration("Hello");
		const { aligner } = openAiFixture(undefined, async () => Response.json({
			usage: { type: "duration", seconds: 2 }, words: [],
		}));
		const command = composeVoiceAlign(() => aligner);
		await expect(command.run({ ...input, openai: true, maxCost: 100 }, {
			project, configuration, confirm: async () => true,
		})).rejects.toMatchObject({ message: expect.stringContaining("charged more than the estimate") });
		const ledger = JSON.parse(await readFile(join(project, ".mds/costs.jsonl"), "utf8"));
		expect(ledger).toMatchObject({ outcome: "refused-request", actualCost: 200 });
	});

	it("releases the claim and refunds the grant when cancellation precedes permit consumption", async () => {
		await importedNarration("Hello");
		const spending = composeSpending(project, configuration);
		await spending.grant.execute(100);
		const { aligner, fetcher } = openAiFixture();
		const cancelled = composeVoiceAlign(() => ({
			provider: aligner.provider, model: aligner.model, estimate: aligner.estimate.bind(aligner),
			align: async () => ({ kind: "cancelled" }),
		}));
		const request = { ...input, openai: true, maxCost: 100 };
		const scope = { project, configuration };
		await expect(cancelled.run(request, scope)).rejects.toMatchObject({ code: "cancelled" });
		expect(fetcher).not.toHaveBeenCalled();
		expect(await spending.costs.execute()).toMatchObject({ total: 0, reserved: 0, openCalls: [] });
		await expect(composeVoiceAlign(() => aligner).run(request, scope)).resolves.toMatchObject({
			estimate: 100,
		});
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it("blocks a competing claim while the same audio is being transcribed", async () => {
		await importedNarration("Hello");
		await composeSpending(project, configuration).grant.execute(1000);
		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		const { fetcher, aligner } = openAiFixture(undefined, async () => {
			started.resolve();
			await finish.promise;
			return Response.json({
				usage: { type: "duration", seconds: 1 },
				words: [{ word: "hello", start: 0.1, end: 0.6 }],
			});
		});
		const command = composeVoiceAlign(() => aligner);
		const args = { ...input, openai: true, maxCost: 100 };
		const scope = { project, configuration };
		const first = command.run(args, scope);
		try {
			await started.promise;
			await expect(command.run(args, scope)).rejects.toMatchObject({ code: "conflict" });
			expect(fetcher).toHaveBeenCalledTimes(2);
		} finally {
			finish.resolve();
			await first;
		}
		await expect(command.run(args, scope)).resolves.toMatchObject({ estimate: 0 });
	});

	it("invalidates word timings after imported audio changes", async () => {
		await importedNarration("Hello");
		const transcribe = vi.fn(async () => [
			{ text: "hello", startMs: 100, endMs: 600, confidence: null, timestampMs: null },
		]);
		const command = composeVoiceAlign(() => localWordAligner(transcribe));
		const scope = { project, configuration };
		await command.run(input, scope);
		const changed = oneSecondWav();
		changed[44] ^= 1;
		await writeFile(join(audio, "narration-scene-0.wav"), changed);
		expect(await prepareVideoCompositions({ projectDirectory: project })).toMatchObject({
			videos: [{ scenes: [{ wordTimings: [{ word: "Hello", startSeconds: 0, endSeconds: 1 }] }], warnings: [expect.stringContaining("Evenly spaced")] }],
		});
		expect((await commands.status.run(input, { projectRoot: project })).steps).toContainEqual(
			expect.objectContaining({ step: "captions", state: "stale", nextCommand: ["voice-align", "intro", "--scene=scene-0", "--estimate-only"] }),
		);
	});

	it("marks an aligned imported recording stale when the script changes", async () => {
		await importedNarration("Hello");
		const command = composeVoiceAlign(() => localWordAligner(async () => [
			{ text: "hello", startMs: 100, endMs: 600, confidence: null, timestampMs: null },
		]));
		await command.run(input, { project, configuration });
		await script("A different line");
		expect((await commands.status.run(input, { projectRoot: project })).steps).toContainEqual(
			expect.objectContaining({
				step: "voice", state: "stale", reason: "The scene's narration changed.",
				nextCommand: ["voice-align", "intro", "--scene=scene-0", "--estimate-only"],
			}),
		);
	});

	it("keeps the imported WAV in a render after changing the script", async () => {
		await importedNarration("Hello");
		const command = composeVoiceAlign(() => localWordAligner(async () => [
			{ text: "hello", startMs: 100, endMs: 600, confidence: null, timestampMs: null },
		]));
		await command.run(input, { project, configuration });
		await script("Hello!");
		await expect(prepareVideoCompositions({ projectDirectory: project })).resolves.toMatchObject({
			videos: [{ narration: [{ path: "videos/intro/audio/narration-scene-0.wav" }],
				warnings: [expect.stringContaining("word timings for an earlier script")] }],
		});
	});

	it("shows the cached fallback without suggesting the same alignment again", async () => {
		await importedNarration("Hello");
		const command = composeVoiceAlign(() => localWordAligner(async () => []));
		await command.run(input, { project, configuration });
		expect((await commands.status.run(input, { projectRoot: project })).steps).toContainEqual(
			expect.objectContaining({
				step: "captions", state: "fresh", nextCommand: null,
				reason: "The transcript could not be matched reliably. Captions use estimated timings.",
			}),
		);
	});

	it("offers the paid adapter after low-confidence local alignment and reuses the billed receipt", async () => {
		await importedNarration("Hello");
		const { aligner, fetcher } = openAiFixture();
		const scope = { project, configuration, confirm: async () => true };
		await composeVoiceAlign(() => localWordAligner(async () => [])).run(input, scope);
		const paid = composeVoiceAlign(() => aligner);
		const args = { ...input, openai: true, maxCost: 100 };
		await expect(paid.run(args, scope)).resolves.toMatchObject({ estimate: 100, result: { clips: [{ usedFallback: false }] } });
		await expect(paid.run(args, scope)).resolves.toMatchObject({ estimate: 0 });
		expect(fetcher).toHaveBeenCalledTimes(2);
	});

	it("fills a synthesized clip with no timings and preserves the synthesis receipt", async () => {
		await script("Hello");
		const scope = { project, configuration, confirm: async () => true };
		await composeVoice(new FakeSpeechSynthesizer()).run(input, scope);
		const sidecar = join(audio, "narration-scene-0.json");
		const before = await readFile(sidecar, "utf8");
		const command = composeVoiceAlign(() => localWordAligner(async () => [
			{ text: "hello", startMs: 100, endMs: 600, confidence: null, timestampMs: null },
		]));
		await command.run(input, scope);
		expect(await readFile(sidecar, "utf8")).toBe(before);
		expect(await prepareVideoCompositions({ projectDirectory: project })).toMatchObject({
			videos: [{ scenes: [{ wordTimings: [{ word: "Hello", startSeconds: 0.1, endSeconds: 0.6 }] }] }],
		});
	});

	it("uses the current synthesis receipt when regenerated audio has a previous alignment", async () => {
		await script("Hello");
		const scope = { project, configuration, confirm: async () => true };
		const voice = composeVoice(new FakeSpeechSynthesizer());
		await voice.run(input, scope);
		await composeVoiceAlign(() => localWordAligner(async () => [
			{ text: "hello", startMs: 100, endMs: 600, confidence: null, timestampMs: null },
		])).run(input, scope);
		await script("Hello!");
		await voice.run(input, scope);
		expect((await commands.status.run(input, { projectRoot: project })).steps).toContainEqual(
			expect.objectContaining({ step: "voice", state: "fresh", sceneId: "scene-0" }),
		);
	});

	it("exposes a free local quote through the CLI without a model or API key", async () => {
		await importedNarration("Hello");
		const output = { log: vi.fn(), error: vi.fn() };
		await expect(runCli(["voice-align", "intro", "--estimate-only", "--json"], output, { project, configuration })).resolves.toBe(0);
		expect(output.log).toHaveBeenCalledWith('{"estimate":0}');
		await expect(readdir(join(project, ".mds"))).rejects.toMatchObject({ code: "ENOENT" });
	});
});
