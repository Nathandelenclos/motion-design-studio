import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type WhisperIntegrity = Readonly<{
	model: { bytes: number; sha256: string };
	windowsFiles: Readonly<Record<string, string>>;
}>;

export const whisperIntegrity: WhisperIntegrity = {
	model: {
		bytes: 147_951_465,
		sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
	},
	// Extracted from Remotion's pinned whisper-bin-x64-1-5-5.zip release.
	windowsFiles: {
		"main.exe": "b1860354e61da085676401636922eec941407faf589688f17e97aa9c70cd33f8",
		"whisper.dll": "f564bc8b35310a0c3221f570c0264e04567380acc24c31510f44e1ddcf51ab65",
		"SDL2.dll": "de23db1694a3c7a4a735e7ecd3d214b2023cc2267922c6c35d30c7fc7370d677",
	},
};

const binaryPin = `main-${process.platform}-${process.arch}.sha256`;

async function fileDigest(file: string, limit: number, exactSize?: number) {
	const stat = await lstat(file);
	if (!stat.isFile() || stat.size > limit || (exactSize !== undefined && stat.size !== exactSize))
		return;
	const hash = createHash("sha256");
	let count = 0;
	for await (const chunk of createReadStream(file)) {
		count += chunk.length;
		if (count > limit) return;
		hash.update(chunk);
	}
	if (count !== stat.size) return;
	return hash.digest("hex");
}

const maxBinaryBytes = 64 * 1024 * 1024;

export async function pinBuiltWhisper(directory: string) {
	if (process.platform === "win32") return;
	const digest = await fileDigest(join(directory, "main"), maxBinaryBytes);
	if (!digest) throw new Error("Missing compiled Whisper executable.");
	await writeFile(join(directory, binaryPin), digest, { flag: "wx", mode: 0o600 });
}

export async function verifyWhisperInstallation(
	directory: string, modelFilename: string, required = whisperIntegrity,
	platform = process.platform,
) {
	try {
		if (!(await lstat(directory)).isDirectory()) return false;
		const model = await fileDigest(join(directory, modelFilename), required.model.bytes, required.model.bytes);
		if (model !== required.model.sha256) return false;
		if (platform === "win32") {
			for (const [file, digest] of Object.entries(required.windowsFiles)) {
				if (await fileDigest(join(directory, file), maxBinaryBytes) !== digest) return false;
			}
			return Boolean(required.windowsFiles["main.exe"]);
		}
		const pin = join(directory, binaryPin);
		const stat = await lstat(pin);
		if (!stat.isFile() || stat.size !== 64) return false;
		const digest = await readFile(pin, "utf8");
		return /^[0-9a-f]{64}$/.test(digest) && await fileDigest(join(directory, "main"), maxBinaryBytes) === digest;
	} catch {
		return false;
	}
}
