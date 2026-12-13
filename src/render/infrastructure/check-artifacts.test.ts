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
    bin: "ffmpeg", args, indent: false, logLevel: "error", binariesDirectory: null, cancelSignal: undefined,
  });
}

it.each([
  { input: "sine=frequency=1000", lufs: -21.05 },
  { input: "anullsrc", lufs: null },
])("measures integrated loudness for $input", async ({ input, lufs }) => {
  const file = join(work, "mix.wav");
  await ffmpeg(["-f", "lavfi", "-i", input, "-t", "1", file]);
  expect(await measureLoudness(file)).toEqual(lufs === null ? null : expect.closeTo(lufs, 0));
});

it("writes a PNG grid with stills in script order and blank unused space", async () => {
  const raw = join(work, "pixel.rgb");
  const stills: string[] = [];
  for (const [index, color] of [[255, 0, 0], [0, 255, 0], [0, 0, 255]].entries()) {
    const still = join(work, `still-${index}.png`);
    await writeFile(raw, Buffer.from(color));
    await ffmpeg(["-f", "image2", "-pixel_format", "rgb24", "-video_size", "1x1", "-c:v",
      "rawvideo", "-i", raw, "-frames:v", "1", "-threads", "1", "-update", "1", still]);
    stills.push(still);
  }
  const output = join(work, "sheet.png");
  await writeContactSheet(stills, output, work, { width: 1, height: 1 });
  const image = await readFile(output);
  expect(image.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([2, 2]);
  const pixels = join(work, "sheet-pixels.rgb");
  await ffmpeg(["-i", output, "-c:v", "rawvideo", "-pix_fmt", "rgb24", "-frames:v", "1",
    "-threads", "1", "-f", "image2", "-update", "1", pixels]);
  expect([...await readFile(pixels)]).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0]);
});
