import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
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
import { maxWhisperDurationSeconds, whisperPcm } from "./whisper-pcm.js";

const model = "base";
const whisperCppVersion = "1.5.5";
const whisperCppCommit = "7395c70a748753e3800b63e3422a2b558a097c80";
const modelFilename = `ggml-${model}.bin`;
// https://huggingface.co/ggerganov/whisper.cpp/commit/80da2d8bfee42b0e836fc3a9890373e5defc00a6
const modelUrl = `https://huggingface.co/ggerganov/whisper.cpp/resolve/80da2d8bfee42b0e836fc3a9890373e5defc00a6/${modelFilename}`;
const modelBytes = 147_951_465;
const modelDigest = "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe";
const installationName = `whisper-${whisperCppVersion}-${model}`;

const whisperWorker = `
	const [moduleUrl, operation, whisperPath, whisperCppVersion, model, inputPath] = process.argv.slice(1);
	const { installWhisperCpp, toCaptions, transcribe } = await import(moduleUrl);
	const stop = new AbortController();
	process.once("SIGTERM", () => stop.abort());
	const options = { printOutput: false, signal: stop.signal };
	if (operation === "install") {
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
		import.meta.resolve("@remotion/install-whisper-cpp"), operation, whisperPath,
		operation === "install" && process.platform !== "win32" ? whisperCppCommit : whisperCppVersion,
		model, inputPath,
	], { cwd: workingDirectory, env: { ...env, PATH: path }, signal, maxBuffer: 2 * 1024 * 1024 });
}

async function verifiedModel(directory: string): Promise<boolean> {
	const file = join(directory, modelFilename);
	try {
		const stat = await lstat(file);
		if (!stat.isFile() || stat.size !== modelBytes) return false;
		const hash = createHash("sha256");
		for await (const chunk of createReadStream(file)) hash.update(chunk);
		return hash.digest("hex") === modelDigest;
	} catch {
		return false;
	}
}

async function installed(directory: string) {
	if (!(await lstat(directory).catch(() => undefined))?.isDirectory()) return false;
	const executable = join(directory, process.platform === "win32" ? "main.exe" : "main");
	const stat = await lstat(executable).catch(() => undefined);
	return stat?.isFile() && await verifiedModel(directory);
}

async function* limitModel(source: AsyncIterable<Uint8Array>) {
	let length = 0;
	for await (const chunk of source) {
		length += chunk.byteLength;
		if (length > modelBytes) throw new Error("Whisper model exceeds its pinned size.");
		yield chunk;
	}
}

export async function installLocalWhisper(configuration: string, signal?: AbortSignal) {
	signal?.throwIfAborted();
	const root = resolve(configuration);
	const directory = join(root, installationName);
	if (await installed(directory)) return;
	if (await lstat(directory).catch(() => undefined)) throw new Error("Invalid Whisper installation.");
	await mkdir(root, { recursive: true, mode: 0o700 });
	const stage = await mkdtemp(join(root, ".whisper-"));
	const build = join(stage, installationName);
	const deadline = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(600_000)]);
	try {
		await runWhisper("install", stage, build, deadline);
		const response = await fetch(modelUrl, { signal: deadline });
		if (!response.ok || !response.body) throw new Error("Could not download the pinned Whisper model.");
		const model = Readable.from(response.body);
		await pipeline(model, limitModel, createWriteStream(join(build, modelFilename), {
			flags: "wx", mode: 0o600,
		}), { signal: deadline });
		if (!await installed(build)) throw new Error("Whisper model failed checksum verification.");
		deadline.throwIfAborted();
		try {
			await rename(build, directory);
		} catch (error) {
			if (!await installed(directory)) throw error;
		}
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}

type Transcribe = (audio: Uint8Array, signal: AbortSignal) => Promise<readonly Caption[]>;

export function localWhisperTranscription(configuration: string): Transcribe {
	return async (audio, signal) => {
		const directory = resolve(configuration, installationName);
		if (!await installed(directory)) throw new Error("Install Whisper before aligning narration.");
		const workingDirectory = await mkdtemp(join(tmpdir(), "mds-whisper-"));
		try {
			const path = join(workingDirectory, "narration.wav");
			await writeFile(path, whisperPcm(audio), { flag: "wx", mode: 0o600 });
			const { stdout } = await runWhisper("transcribe", workingDirectory, directory, signal, path);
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
