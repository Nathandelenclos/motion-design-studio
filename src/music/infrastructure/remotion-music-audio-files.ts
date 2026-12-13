import { createHash, randomUUID } from "node:crypto";
import { constants, link, lstat, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { RenderInternals } from "@remotion/renderer";
import { musicFilePath } from "../application/music-library.js";
import type { MusicAudioFiles } from "../application/ports/music-audio.js";
import { type BeatTiming, estimateBeatTiming } from "../domain/beat-grid.js";
import { maxMusicSeconds } from "../application/use-cases/fit-music.js";

const sampleRate = 48_000;
const channels = 2;
const maxInputBytes = 256 * 1024 * 1024;
const demuxers = new Map([
  [".wav", "wav"], [".mp3", "mp3"], [".ogg", "ogg"], [".m4a", "mov"], [".aac", "aac"], [".flac", "flac"],
]);

export class RemotionMusicAudioFiles implements MusicAudioFiles {
  private readonly analysis = new Map<string, {
    revision: string; timing: Promise<BeatTiming | undefined>;
  }>();

  async estimate(projectRoot: string, file: string): Promise<BeatTiming | undefined> {
    const path = join(projectRoot, musicFilePath.parse(file));
    const stat = await lstat(path, { bigint: true });
    const revision = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    const cached = this.analysis.get(path);
    if (cached?.revision === revision) return cached.timing;
    const timing = this.decode(projectRoot, file).then(({ samples, sampleRate, channels }) =>
      estimateBeatTiming(samples, sampleRate, channels));
    if (this.analysis.size >= 16) {
      const oldest = this.analysis.keys().next().value;
      if (oldest !== undefined) this.analysis.delete(oldest);
    }
    this.analysis.set(path, { revision, timing });
    try {
      return await timing;
    } catch (error) {
      if (this.analysis.get(path)?.timing === timing) this.analysis.delete(path);
      throw error;
    }
  }

  async decode(projectRoot: string, file: string) {
    const path = musicFilePath.parse(file);
    const format = demuxers.get(extname(path).toLowerCase());
    const parts = path.split("/");
    let parent = projectRoot;
    for (const part of parts.slice(0, -1)) {
      parent = join(parent, part);
      if (!(await lstat(parent)).isDirectory()) throw new Error("Music must be a local file.");
    }
    const work = await mkdtemp(join(tmpdir(), "mds-music-"));
    try {
      const input = await open(join(projectRoot, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let source: Buffer;
      try {
        const stat = await input.stat();
        if (!stat.isFile() || !format) throw new Error("Invalid music file.");
        if (stat.size > maxInputBytes) throw new RangeError("Source music must be at most 256 MiB.");
        source = Buffer.alloc(stat.size);
        const { bytesRead } = await input.read({ buffer: source, position: 0 });
        if (bytesRead !== stat.size) throw new Error("Music file changed while reading.");
      } finally {
        await input.close();
      }
      const sourcePath = join(work, "source");
      const pcmPath = join(work, "audio.wav");
      await writeFile(sourcePath, source);
      await RenderInternals.callFf({
        bin: "ffmpeg", indent: false, logLevel: "error", binariesDirectory: null,
        cancelSignal: undefined, options: { timeout: 30_000 },
        args: [
          "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file",
          "-f", format, "-threads", "1",
          ...(format === "mov" ? ["-enable_drefs", "0"] : []),
          "-i", sourcePath, "-map", "0:a:0", "-map_metadata", "-1",
          "-fflags", "+bitexact", "-flags:a", "+bitexact", "-t", String(maxMusicSeconds + 1),
          "-ac", String(channels), "-ar", String(sampleRate), "-c:a", "pcm_s16le", "-f", "wav", pcmPath,
        ],
      });
      const wave = await readFile(pcmPath);
      if (wave.toString("ascii", 36, 40) !== "data") throw new Error("Unexpected PCM WAV header.");
      const pcm = wave.subarray(44);
      if (pcm.length > maxMusicSeconds * sampleRate * channels * 2) {
        throw new RangeError("Source music must be at most ten minutes long.");
      }
      if (pcm.length === 0 || pcm.length % 4 !== 0) throw new Error("The source did not decode to valid audio.");
      const samples = new Int16Array(pcm.length / 2);
      for (let index = 0; index < samples.length; index++) samples[index] = pcm.readInt16LE(index * 2);
      return { samples, sampleRate, channels };
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  async publishFit(projectRoot: string, audio: Uint8Array): Promise<string> {
    const file = `library/music/fit-${createHash("sha256").update(audio).digest("hex")}.wav`;
    const path = join(projectRoot, file);
    const temporary = `${path}.${randomUUID()}.tmp`;
    if (!(await lstat(join(projectRoot, "library"))).isDirectory() ||
        !(await lstat(join(projectRoot, "library/music"))).isDirectory()) {
      throw new Error("Music must be published under the local library.");
    }
    try {
      await writeFile(temporary, audio, { flag: "wx" });
      await link(temporary, path);
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST")) throw error;
      const existing = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await existing.stat();
        if (!stat.isFile() || stat.size !== audio.length || !(await existing.readFile()).equals(audio)) {
          throw new Error("The generated music asset already exists with different content.");
        }
      } finally {
        await existing.close();
      }
    } finally {
      await rm(temporary, { force: true });
    }
    return file;
  }
}
