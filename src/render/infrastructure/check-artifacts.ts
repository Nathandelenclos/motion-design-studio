import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

async function ffmpeg(args: string[]) {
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

export async function measureLoudness(audio: string) {
  const { stderr } = await ffmpeg(["-hide_banner", "-i", audio, "-af", "loudnorm=print_format=json", "-f", "null", "-"]);
  const level = /"input_i"\s*:\s*"(-?\d+(?:\.\d+)?|-inf)"/.exec(stderr)?.[1];
  if (level === undefined) throw new Error("Missing loudness measurement.");
  return level === "-inf" ? null : Number(level);
}

export async function writeContactSheet(
  stills: string[],
  output: string,
  work: string,
  { width, height }: { width: number; height: number },
) {
  const columns = Math.ceil(Math.sqrt(stills.length));
  const rows = Math.ceil(stills.length / columns);
  const scale = Math.min(1, 320 / Math.max(width, height), 4096 / (width * columns), 4096 / (height * rows));
  const tileWidth = Math.max(1, Math.floor(width * scale));
  const tileHeight = Math.max(1, Math.floor(height * scale));
  const stride = tileWidth * 3;
  const sheet = Buffer.alloc(columns * rows * stride * tileHeight);
  const tileFile = join(work, "tile.rgb");
  for (const [index, path] of stills.entries()) {
    await ffmpeg(["-y", "-loglevel", "error", "-i", path, "-vf", `scale=${tileWidth}:${tileHeight}`,
      "-frames:v", "1", "-threads", "1", "-pix_fmt", "rgb24", "-c:v", "rawvideo", "-f", "image2", "-update", "1", tileFile]);
    const tile = await readFile(tileFile);
    if (tile.length !== stride * tileHeight) throw new Error("Unexpected still dimensions.");
    const x = index % columns;
    const y = Math.floor(index / columns) * tileHeight;
    for (let row = 0; row < tileHeight; row++) {
      tile.copy(sheet, ((y + row) * columns + x) * stride, row * stride, (row + 1) * stride);
    }
  }
  const sheetFile = join(work, "sheet.rgb");
  await writeFile(sheetFile, sheet);
  await ffmpeg(["-loglevel", "error", "-f", "image2", "-pixel_format", "rgb24",
    "-video_size", `${columns * tileWidth}x${rows * tileHeight}`, "-c:v", "rawvideo", "-i", sheetFile,
    "-frames:v", "1", "-threads", "1", "-update", "1", output]);
}
