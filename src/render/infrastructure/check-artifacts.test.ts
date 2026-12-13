import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RenderInternals } from "@remotion/renderer";
import { afterEach, beforeEach, expect, it } from "vitest";
import { measureLoudness, writeContactSheet } from "./check-artifacts.js";

let work: string;
beforeEach(async () => {
	work = await mkdtemp(join(tmpdir(), "mds-check-artifacts-"));
});
afterEach(async () => {
	await rm(work, { recursive: true, force: true });
});

function ffmpeg(args: string[]) {
	return RenderInternals.callFf({
		bin: "ffmpeg",
		args,
		indent: false,
		logLevel: "error",
		binariesDirectory: null,
		cancelSignal: undefined,
	});
}

it.each([
	{ input: "sine=frequency=1000", lufs: -21.05 },
	{ input: "anullsrc", lufs: null },
])("measures integrated loudness for $input", async ({ input, lufs }) => {
	const file = join(work, "mix.wav");
	await ffmpeg([
		"-f",
		"lavfi",
		"-i",
		input,
		"-t",
		"1",
		"-ac",
		"2",
		"-ar",
		"48000",
		file,
	]);
	const result = await measureLoudness([file]);
	if (lufs === null) {
		expect(result).toEqual({ loudnessLufs: null, truePeakDbtp: null });
	} else {
		expect(result).toEqual({
			loudnessLufs: expect.closeTo(lufs, 0),
			truePeakDbtp: expect.any(Number),
		});
	}
});

it("keeps gated loudness and inter-sample peak across audio chunks", async () => {
	const tone = join(work, "tone.wav");
	const silence = join(work, "silence.wav");
	const joined = join(work, "joined.wav");
	const sample = Math.round((32_767 * 0.9) / Math.sqrt(2));
	const toneFrames = 3 * 48_000;
	const pcm = Buffer.alloc(44 + toneFrames * 4);
	pcm.write("RIFF", 0);
	pcm.writeUInt32LE(pcm.length - 8, 4);
	pcm.write("WAVEfmt ", 8);
	pcm.writeUInt32LE(16, 16);
	pcm.writeUInt16LE(1, 20);
	pcm.writeUInt16LE(2, 22);
	pcm.writeUInt32LE(48_000, 24);
	pcm.writeUInt32LE(48_000 * 4, 28);
	pcm.writeUInt16LE(4, 32);
	pcm.writeUInt16LE(16, 34);
	pcm.write("data", 36);
	pcm.writeUInt32LE(pcm.length - 44, 40);
	for (let frame = 0; frame < toneFrames; frame++) {
		const level = frame % 4 < 2 ? sample : -sample;
		pcm.writeInt16LE(level, 44 + frame * 4);
		pcm.writeInt16LE(level, 46 + frame * 4);
	}
	await writeFile(tone, pcm);
	await ffmpeg(["-f", "lavfi", "-i", "anullsrc=r=48000", "-t", "6", silence]);
	const padded = Buffer.alloc(44 + 9 * 48_000 * 4);
	pcm.copy(padded);
	padded.writeUInt32LE(padded.length - 8, 4);
	padded.writeUInt32LE(padded.length - 44, 40);
	await writeFile(joined, padded);
	const compact = await measureLoudness([tone]);
	const continuous = await measureLoudness([tone, silence]);
	expect(continuous).toEqual(await measureLoudness([joined]));
	expect(compact.loudnessLufs).not.toBeNull();
	expect(
		Math.abs((continuous.loudnessLufs ?? 100) - (compact.loudnessLufs ?? -100)),
	).toBeLessThan(0.5);
	expect(continuous.truePeakDbtp).toBeGreaterThan(-2);
	expect(continuous.truePeakDbtp).toBeCloseTo(compact.truePeakDbtp ?? 100, 1);
});

it("writes a PNG grid with stills in script order and blank unused space", async () => {
	const raw = join(work, "pixel.rgb");
	const stills: string[] = [];
	for (const [index, color] of [
		[255, 0, 0],
		[0, 255, 0],
		[0, 0, 255],
	].entries()) {
		const still = join(work, `still-${index}.png`);
		await writeFile(raw, Buffer.from(color));
		await ffmpeg([
			"-f",
			"image2",
			"-pixel_format",
			"rgb24",
			"-video_size",
			"1x1",
			"-c:v",
			"rawvideo",
			"-i",
			raw,
			"-frames:v",
			"1",
			"-threads",
			"1",
			"-update",
			"1",
			still,
		]);
		stills.push(still);
	}
	const output = join(work, "sheet.png");
	await writeContactSheet(stills, stills.length, output, work, {
		width: 1,
		height: 1,
	});
	const image = await readFile(output);
	expect(image.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
	expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([2, 2]);
	const pixels = join(work, "sheet-pixels.rgb");
	await ffmpeg([
		"-i",
		output,
		"-c:v",
		"rawvideo",
		"-pix_fmt",
		"rgb24",
		"-frames:v",
		"1",
		"-threads",
		"1",
		"-f",
		"image2",
		"-update",
		"1",
		pixels,
	]);
	expect([...(await readFile(pixels))]).toEqual([
		255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0,
	]);
});
