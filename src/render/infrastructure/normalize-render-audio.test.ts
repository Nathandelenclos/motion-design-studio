import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { measureLoudness, runRenderFfmpeg } from "./check-artifacts.js";
import { normalizeRenderAudio } from "./normalize-render-audio.js";

let work: string;
let video: string;
let mix: string;
let output: string;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "mds audio ' ; "));
  video = join(work, "without-audio.mp4");
  mix = join(work, "mix.wav");
  output = join(work, "normalized.mp4");
  const image = join(work, "frame.rgb");
  await writeFile(image, Buffer.alloc(32 * 32 * 3, 128));
  await runRenderFfmpeg([
    "-loglevel", "error", "-f", "image2", "-pixel_format", "rgb24", "-loop", "1",
    "-video_size", "32x32", "-framerate", "12", "-c:v", "rawvideo", "-i", image,
    "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", video,
  ]);
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

async function generateMix(amplitude: (frame: number) => number) {
  const raw = join(work, "samples.pcm");
  const pcm = Buffer.alloc(2 * 48_000 * 4);
  for (let frame = 0; frame < 2 * 48_000; frame++) {
    const sample = Math.round(32_767 * amplitude(frame) * Math.sin(2 * Math.PI * frame / 48));
    pcm.writeInt16LE(sample, frame * 4);
    pcm.writeInt16LE(sample, frame * 4 + 2);
  }
  await writeFile(raw, pcm);
  await runRenderFfmpeg([
    "-loglevel", "error", "-f", "s16le", "-ar", "48000", "-ac", "2", "-i", raw, mix,
  ]);
}

it.each([
  ["youtube", -14],
  ["ebu-r128", -23],
  ["podcast", -16],
] as const)("reaches the %s target within 1 LU in the encoded export", async (preset, target) => {
  await generateMix(() => 0.06);
  const before = await measureLoudness(mix);
  expect(Math.abs((before.loudnessLufs ?? 100) - target)).toBeGreaterThan(1);

  await normalizeRenderAudio(video, mix, output, preset);

  const after = await measureLoudness(output);
  expect(Math.abs((after.loudnessLufs ?? 100) - target)).toBeLessThanOrEqual(1);
  expect(after.truePeakDbtp).toBeLessThanOrEqual(-1);
});

it("produces identical bytes when encoding the same mix twice", async () => {
  await generateMix(() => 0.06);
  await normalizeRenderAudio(video, mix, output, "youtube");
  const repeated = join(work, "repeat.mp4");
  await normalizeRenderAudio(video, mix, repeated, "youtube");
  expect(await readFile(repeated)).toEqual(await readFile(output));
});

it("keeps a transient below the true peak ceiling when the mix needs more gain", async () => {
  await generateMix((frame) => frame >= 48_000 && frame < 48_048 ? 0.99 : 0.02);
  const before = await measureLoudness(mix);
  expect(before.truePeakDbtp).toBeGreaterThan(-1);

  await normalizeRenderAudio(video, mix, output, "youtube");

  const after = await measureLoudness(output);
  expect(after.truePeakDbtp).toBeLessThanOrEqual(-1);
  expect(after.loudnessLufs).toBeLessThan(-15);
});

it("preserves silence", async () => {
  await generateMix(() => 0);
  await normalizeRenderAudio(video, mix, output, "youtube");
  expect(await measureLoudness(output)).toEqual({ loudnessLufs: null, truePeakDbtp: null });
});

it("reports the reached loudness when the true peak ceiling prevents reaching the target", async () => {
  await generateMix((frame) => frame >= 48_000 && frame < 48_048 ? 0.99 : 0.02);

  const warning = await normalizeRenderAudio(video, mix, output, "youtube");

  const after = await measureLoudness(output);
  expect(warning).toBe(
    `Loudness reached ${after.loudnessLufs?.toFixed(2)} LUFS instead of -14 LUFS because gain was limited by the -1 dBTP true peak ceiling.`,
  );
});
