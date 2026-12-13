import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { z } from "zod";
import type { Caption } from "@remotion/captions";
import type { Permit } from "../../providers/index.js";
import { cost } from "../../shared/index.js";
import { NarrationError } from "../application/narration-error.js";
import { alignmentAudioDigest, alignmentKey, type AlignmentAudio, type AlignmentRequest, type WordAligner } from "../application/ports/word-aligner.js";
import { captionWords } from "./whisper-captions.js";
import { withoutWhisperBuildProbe } from "./whisper-build.js";
import { pinBuiltWhisper, verifyWhisperInstallation, type WhisperIntegrity, whisperIntegrity } from "./whisper-integrity.js";
import { maxWhisperDurationSeconds, whisperPcm } from "./whisper-pcm.js";

const model = "base";
const whisperCppVersion = "1.5.5";
const whisperCppCommit = "7395c70a748753e3800b63e3422a2b558a097c80";
const modelFilename = `ggml-${model}.bin`;
// https://huggingface.co/ggerganov/whisper.cpp/commit/80da2d8bfee42b0e836fc3a9890373e5defc00a6
const modelUrl = `https://huggingface.co/ggerganov/whisper.cpp/resolve/80da2d8bfee42b0e836fc3a9890373e5defc00a6/${modelFilename}`;
const installationName = `whisper-${whisperCppVersion}-${model}`;

const whisperWorker = `
	const [moduleUrl, operation, whisperPath, whisperCppVersion, model, inputPath] = process.argv.slice(1);
	const { installWhisperCpp, toCaptions, transcribe } = await import(moduleUrl);
	const stop = new AbortController();
	process.once("SIGTERM", () => stop.abort());
	const options = { printOutput: false, signal: stop.signal };
	if (operation === "install" && process.platform !== "win32") {
		const { execFile } = await import("node:child_process");
		const { readFile, writeFile } = await import("node:fs/promises");
		const { join } = await import("node:path");
		const { promisify } = await import("node:util");
		const execute = promisify(execFile);
		const execution = { signal: stop.signal };
		const checkout = { ...execution, cwd: whisperPath };
		await execute("git", ["clone", "--no-checkout", "--", "https://github.com/ggml-org/whisper.cpp.git", whisperPath], execution);
		await execute("git", ["checkout", "--detach", whisperCppVersion], checkout);
		const { stdout } = await execute("git", ["rev-parse", "HEAD"], checkout);
		if (stdout.trim() !== whisperCppVersion) throw new Error("Whisper source does not match the pinned commit.");
		const makefile = join(whisperPath, "Makefile");
		const withoutProbe = ${withoutWhisperBuildProbe.toString()};
		await writeFile(makefile, withoutProbe(await readFile(makefile, "utf8")));
		await execute("make", ["main"], { ...checkout, env: { ...process.env, WHISPER_METAL_EMBED_LIBRARY: "1" } });
	} else if (operation === "install") {
		await installWhisperCpp({ ...options, to: whisperPath, version: whisperCppVersion });
	} else {
		const whisperCppOutput = await transcribe({
			...options, inputPath, whisperPath, whisperCppVersion, model, tokenLevelTimestamps: true,
			additionalArgs: ["-l", "auto", "--split-on-word"],
		});
		process.stdout.write(JSON.stringify(toCaptions({ whisperCppOutput }).captions));
	}
`;

const runFile = promisify(execFile);
const captionSchema = z.array(z.object({
	text: z.string(), startMs: z.number(), endMs: z.number(),
	timestampMs: z.number().nullable(), confidence: z.number().nullable(),
}));

// The Remotion package writes to a fixed filename in its working directory.
async function runWhisper(
	operation: "install" | "transcribe",
	workingDirectory: string,
	whisperPath: string,
	signal: AbortSignal,
	inputPath = "",
	moduleUrl = import.meta.resolve("@remotion/install-whisper-cpp"),
) {
	const env = Object.fromEntries(
		["SystemRoot", "SYSTEMROOT", "WINDIR", "TMP", "TEMP", "TMPDIR", "HOME", "USERPROFILE"]
			.flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]]),
	);
	const path = (process.env.PATH ?? "").split(delimiter).filter((entry) =>
		isAbsolute(entry) && !/(^|[\\/])node_modules([\\/]|$)/.test(entry),
	).join(delimiter);
	return runFile(process.execPath, [
		"--input-type=module", "-e", whisperWorker,
		moduleUrl, operation, whisperPath,
		operation === "install" && process.platform !== "win32" ? whisperCppCommit : whisperCppVersion,
		model, inputPath,
	], { cwd: workingDirectory, env: { ...env, PATH: path }, signal, maxBuffer: 2 * 1024 * 1024 });
}

async function* limitModel(source: AsyncIterable<Uint8Array>, modelBytes: number) {
	let length = 0;
	for await (const chunk of source) {
		length += chunk.byteLength;
		if (length > modelBytes) throw new Error("Whisper model exceeds its pinned size.");
		yield chunk;
	}
}

export async function installLocalWhisper(
	configuration: string, signal?: AbortSignal, integrity = whisperIntegrity,
) {
	signal?.throwIfAborted();
	const root = resolve(configuration);
	const directory = join(root, installationName);
	if (await verifyWhisperInstallation(directory, modelFilename, integrity)) return;
	if (await lstat(directory).catch(() => undefined)) {
		throw new NarrationError("check-failed", `Whisper integrity verification failed at ${directory}. Move that directory aside and rerun voice-align-install.`);
	}
	await mkdir(root, { recursive: true, mode: 0o700 });
	const stage = await mkdtemp(join(root, ".whisper-"));
	const build = join(stage, installationName);
	const deadline = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(600_000)]);
	try {
		await runWhisper("install", stage, build, deadline);
		await pinBuiltWhisper(build);
		const response = await fetch(modelUrl, { signal: deadline });
		if (!response.ok || !response.body) throw new Error("Could not download the pinned Whisper model.");
		const model = Readable.from(response.body);
		await pipeline(model, (source) => limitModel(source, integrity.model.bytes), createWriteStream(join(build, modelFilename), {
			flags: "wx", mode: 0o600,
		}), { signal: deadline });
		if (!await verifyWhisperInstallation(build, modelFilename, integrity)) throw new Error("Whisper executable or model failed checksum verification.");
		deadline.throwIfAborted();
		try {
			await rename(build, directory);
		} catch (error) {
			if (!await verifyWhisperInstallation(directory, modelFilename, integrity)) throw error;
		}
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}

type Transcribe = (audio: Uint8Array, signal: AbortSignal) => Promise<readonly Caption[]>;

export function localWhisperTranscription(
	configuration: string,
	integrity?: WhisperIntegrity,
	moduleUrl?: string,
): Transcribe {
	return async (audio, signal) => {
		const directory = resolve(configuration, installationName);
		if (!await verifyWhisperInstallation(directory, modelFilename, integrity)) {
			throw new Error("The Whisper executable or model could not be verified. Run voice-align-install.");
		}
		const workingDirectory = await mkdtemp(join(tmpdir(), "mds-whisper-"));
		try {
			const path = join(workingDirectory, "narration.wav");
			await writeFile(path, whisperPcm(audio), { flag: "wx", mode: 0o600 });
			const { stdout } = await runWhisper("transcribe", workingDirectory, directory, signal, path, moduleUrl);
			return captionSchema.parse(JSON.parse(stdout));
		} finally {
			await rm(workingDirectory, { recursive: true, force: true });
		}
	};
}

export class WhisperCppWordAligner implements WordAligner {
	readonly provider = "whisper-cpp" as const;
	readonly model = `${model}-${whisperCppVersion}`;

	constructor(private readonly transcribe: Transcribe) {}

	estimate({ durationSeconds }: AlignmentAudio) {
		if (durationSeconds > maxWhisperDurationSeconds) {
			throw new NarrationError("check-failed", `Local alignment accepts PCM WAV clips of up to ${maxWhisperDurationSeconds} seconds.`);
		}
		return cost(0);
	}

	async align({ audio }: AlignmentRequest, permit: Permit) {
		if (permit.provider !== this.provider ||
			permit.generationKey !== alignmentKey(this, alignmentAudioDigest(audio)))
			return { kind: "refused-request" as const };
		if (permit.signal.aborted) return { kind: "cancelled" as const };
		try {
			await permit.consume();
			const signal = AbortSignal.any([permit.signal, AbortSignal.timeout(300_000)]);
			const captions = await this.transcribe(audio, signal);
			if (signal.aborted) return { kind: "cancelled" as const };
			return { kind: "succeeded" as const, words: captionWords(captions) };
		} catch {
			return { kind: permit.signal.aborted ? "cancelled" as const : "unreachable" as const };
		}
	}
}
