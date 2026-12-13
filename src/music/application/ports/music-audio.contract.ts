import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeWave } from "../encode-wave.js";
import type { MusicAudioFiles } from "./music-audio.js";

export function musicAudioFilesContract(files: MusicAudioFiles) {
  describe("music audio files", () => {
    let root: string;
    const source = "library/music/source.wav";

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "mds-music-contract-"));
      await mkdir(join(root, "library/music"), { recursive: true });
    });
    afterEach(async () => rm(root, { force: true, recursive: true }));

    it("publishes the same generated audio once, including concurrent callers", async () => {
      const wave = encodeWave(Int16Array.of(0, 2_000, 0), 8_000, 1);
      const [first, second] = await Promise.all([files.publishFit(root, wave), files.publishFit(root, wave)]);
      expect(first).toBe(second);
      expect((await readFile(join(root, first))).equals(wave)).toBe(true);
    });

    it("rejects a generated source longer than ten minutes with a source-specific message", async () => {
      const sampleRate = 8_000;
      const wave = encodeWave(new Int16Array(sampleRate * 601), sampleRate, 1);
      await writeFile(join(root, source), wave);
      await expect(files.decode(root, source)).rejects.toThrow("Source music must be at most ten minutes long.");
    });
  });
}
