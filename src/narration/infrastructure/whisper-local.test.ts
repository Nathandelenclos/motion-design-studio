import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { alignmentPermit, alignmentRequest, wordAlignerContract } from "../application/ports/word-aligner.contract.js";
import { localWhisperTranscription, WhisperCppWordAligner } from "./whisper-cpp-word-aligner.js";
import { pinBuiltWhisper, type WhisperIntegrity, verifyWhisperInstallation } from "./whisper-integrity.js";

const sha256 = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
const fakeModel = "fake whisper weights";
const model = { bytes: Buffer.byteLength(fakeModel), sha256: sha256(fakeModel) };
const caption = { text: "hello", startMs: 100, endMs: 600, confidence: null, timestampMs: null };

describe("local Whisper with a synthetic executable", () => {
	let configuration: string;
	let installation: string;
	let executable: string;
	let aligner: WhisperCppWordAligner;
	let invoked: string;

	beforeEach(async () => {
		configuration = await mkdtemp(join(tmpdir(), "mds-local-whisper-"));
		installation = join(configuration, "whisper-1.5.5-base");
		invoked = join(installation, "invoked");
		await mkdir(installation);
		await writeFile(join(installation, "ggml-base.bin"), fakeModel);

		const integrity: WhisperIntegrity = { model, windowsFiles: { "main.exe": sha256("stub") } };
		let moduleUrl: string | undefined;
		if (process.platform === "win32") {
			executable = join(installation, "main.exe");
			await writeFile(executable, "stub");
			const module = join(configuration, "whisper-stub.mjs");
			await writeFile(module, `
				import { writeFile } from "node:fs/promises";
				import { join } from "node:path";
				export const transcribe = async ({ whisperPath }) => {
					await writeFile(join(whisperPath, "invoked"), "");
					return {};
				};
				export const toCaptions = () => ({ captions: [${JSON.stringify(caption)}] });
			`);
			moduleUrl = pathToFileURL(module).href;
		} else {
			executable = join(installation, "main");
			await writeFile(executable, `#!/bin/sh
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--output-file" ]; then
    shift
    printf '%s' '{"transcription":[{"text":"hello","offsets":{"from":100,"to":600},"tokens":[{"t_dtw":-1,"p":1}]}]}' > "$1.json"
    printf '' > invoked
    exit 0
  fi
  shift
done
exit 1
`, { mode: 0o700 });
			await pinBuiltWhisper(installation);
		}
		aligner = new WhisperCppWordAligner(localWhisperTranscription(configuration, integrity, moduleUrl));
	});

	afterEach(async () => {
		await rm(configuration, { recursive: true, force: true });
	});

	wordAlignerContract(() => ({ aligner, contacted: () => existsSync(invoked) }));

	it("refuses to execute after the verified executable is changed", async () => {
		await appendFile(executable, "\nmodified");
		await expect(aligner.align(alignmentRequest, alignmentPermit(aligner))).resolves.toMatchObject({ kind: "unreachable" });
		expect(existsSync(invoked)).toBe(false);
	});
});

it("rejects a tampered Windows library even when the executable and model match", async () => {
	const directory = await mkdtemp(join(tmpdir(), "mds-whisper-windows-"));
	try {
		const windowsFiles = { "main.exe": sha256("stub"), "whisper.dll": sha256("library") };
		await writeFile(join(directory, "ggml-base.bin"), fakeModel);
		await writeFile(join(directory, "main.exe"), "stub");
		await writeFile(join(directory, "whisper.dll"), "library");
		await expect(verifyWhisperInstallation(directory, "ggml-base.bin", { model, windowsFiles }, "win32"))
			.resolves.toBe(true);
		await writeFile(join(directory, "whisper.dll"), "changed");
		await expect(verifyWhisperInstallation(directory, "ggml-base.bin", { model, windowsFiles }, "win32"))
			.resolves.toBe(false);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
