import { open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const checkAudioSampleRate = 48_000;
export const checkAudioBatchSeconds = 10;
const bytesPerSampleFrame = 4;
const maxWaveBytes =
	checkAudioBatchSeconds * checkAudioSampleRate * bytesPerSampleFrame +
	64 * 1024;

export async function runRenderFfmpeg(args: string[]) {
	const { RenderInternals } = await import("@remotion/renderer");
	return RenderInternals.callFf({
		bin: "ffmpeg",
		args: ["-nostdin", ...args],
		logLevel: "error",
		indent: false,
		binariesDirectory: null,
		cancelSignal: undefined,
	});
}

async function readPcm(path: string) {
	const handle = await open(path, "r");
	try {
		const { size } = await handle.stat();
		if (size < 12 || size > maxWaveBytes)
			throw new Error("Unexpected audio chunk size.");
		const wave = Buffer.alloc(size);
		const { bytesRead } = await handle.read(wave, 0, size, 0);
		if (
			bytesRead !== size ||
			wave.toString("ascii", 0, 4) !== "RIFF" ||
			wave.toString("ascii", 8, 12) !== "WAVE" ||
			wave.readUInt32LE(4) !== size - 8
		) {
			throw new Error("Invalid audio chunk.");
		}

		let formatMatches = false;
		for (let offset = 12; offset + 8 <= size; ) {
			const type = wave.toString("ascii", offset, offset + 4);
			const length = wave.readUInt32LE(offset + 4);
			const start = offset + 8;
			offset = start + length + (length % 2);
			if (offset > size) break;
			if (type === "fmt " && length >= 16) {
				formatMatches =
					wave.readUInt16LE(start) === 1 &&
					wave.readUInt16LE(start + 2) === 2 &&
					wave.readUInt32LE(start + 4) === checkAudioSampleRate &&
					wave.readUInt16LE(start + 12) === bytesPerSampleFrame &&
					wave.readUInt16LE(start + 14) === 16;
			}
			if (
				type === "data" &&
				formatMatches &&
				length > 0 &&
				length % bytesPerSampleFrame === 0
			) {
				return wave.subarray(start, start + length);
			}
		}
		throw new Error("Unexpected audio chunk format.");
	} finally {
		await handle.close();
	}
}

export async function measureLoudness(
	source: string | AsyncIterable<string> | Iterable<string>,
) {
	const { RenderInternals } = await import("@remotion/renderer");
	const inputArgs = typeof source === "string"
		? ["-protocol_whitelist", "file", "-i", source]
		: ["-f", "s16le", "-ar", String(checkAudioSampleRate), "-ac", "2", "-i", "pipe:0"];
	const analyzer = RenderInternals.callFf({
		bin: "ffmpeg",
		args: [
			"-nostdin",
			"-hide_banner",
			"-nostats",
			...inputArgs,
			"-map",
			"0:a:0",
			"-af",
			"loudnorm=print_format=json",
			"-f",
			"null",
			"-",
		],
		logLevel: "error",
		indent: false,
		binariesDirectory: null,
		cancelSignal: undefined,
	});
	async function* samples(chunks: AsyncIterable<string> | Iterable<string>) {
		for await (const path of chunks) yield await readPcm(path);
	}

	let input: Promise<void> | undefined;
	if (typeof source !== "string") {
		if (!analyzer.stdin) {
			analyzer.kill();
			await Promise.allSettled([analyzer]);
			throw new Error("Audio analysis input is unavailable.");
		}
		input = pipeline(
			Readable.from(samples(source), { objectMode: false, highWaterMark: 64 * 1024 }),
			analyzer.stdin,
		);
	}
	try {
		const [{ stderr }] = await Promise.all([analyzer, input]);
		const level = numberOrSilence(
			/"input_i"\s*:\s*"([^"]+)"/.exec(stderr)?.[1],
		);
		const peak = numberOrSilence(
			/"input_tp"\s*:\s*"([^"]+)"/.exec(stderr)?.[1],
		);
		return { loudnessLufs: level, truePeakDbtp: peak };
	} catch (error) {
		analyzer.kill();
		await Promise.allSettled([analyzer, input]);
		throw error;
	}
}

function numberOrSilence(value: string | undefined) {
	if (value === "-inf") return null;
	const measurement = Number(value);
	if (value === undefined || !/^-?\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(measurement))
		throw new Error("Missing audio measurement.");
	return measurement;
}

export async function writeContactSheet(
  stills: AsyncIterable<string> | Iterable<string>,
  count: number,
  output: string,
  work: string,
  { width, height }: { width: number; height: number },
) {
  const columns = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  const scale = Math.min(1, 320 / Math.max(width, height), 4096 / (width * columns), 4096 / (height * rows));
  const tileWidth = Math.max(1, Math.floor(width * scale));
  const tileHeight = Math.max(1, Math.floor(height * scale));
  const stride = tileWidth * 3;
  const sheet = Buffer.alloc(columns * rows * stride * tileHeight);
  const tileFile = join(work, "tile.rgb");
  let index = 0;
  for await (const path of stills) {
    await runRenderFfmpeg(["-y", "-loglevel", "error", "-i", path, "-vf", `scale=${tileWidth}:${tileHeight}`,
      "-frames:v", "1", "-threads", "1", "-pix_fmt", "rgb24", "-c:v", "rawvideo", "-f", "image2", "-update", "1", tileFile]);
    const tile = await readFile(tileFile);
    if (tile.length !== stride * tileHeight) throw new Error("Unexpected still dimensions.");
    const x = index % columns;
    const y = Math.floor(index / columns) * tileHeight;
    for (let row = 0; row < tileHeight; row++) {
      tile.copy(sheet, ((y + row) * columns + x) * stride, row * stride, (row + 1) * stride);
    }
    index++;
  }
  const sheetFile = join(work, "sheet.rgb");
  await writeFile(sheetFile, sheet);
  await runRenderFfmpeg(["-loglevel", "error", "-f", "image2", "-pixel_format", "rgb24",
    "-video_size", `${columns * tileWidth}x${rows * tileHeight}`, "-c:v", "rawvideo", "-i", sheetFile,
    "-frames:v", "1", "-threads", "1", "-update", "1", output]);
}
