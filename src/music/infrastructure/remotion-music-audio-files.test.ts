import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { encodeWave } from "../application/encode-wave.js";
import { musicAudioFilesContract } from "../application/ports/music-audio.contract.js";
import { RemotionMusicAudioFiles } from "./remotion-music-audio-files.js";

musicAudioFilesContract(new RemotionMusicAudioFiles());

it("reuses analysis for the same source revision, then reanalyzes changed audio", async () => {
  const root = await mkdtemp(join(tmpdir(), "mds-music-cache-"));
  const file = "library/music/source.wav";
  try {
    await mkdir(join(root, "library/music"), { recursive: true });
    const adapter = new RemotionMusicAudioFiles();
    const decode = vi.spyOn(adapter, "decode");
    await writeFile(join(root, file), encodeWave(new Int16Array(8_000), 8_000, 1));
    expect(await adapter.estimate(root, file)).toBeUndefined();
    expect(await adapter.estimate(root, file)).toBeUndefined();
    expect(decode).toHaveBeenCalledTimes(1);

    const clicks = new Int16Array(8_000 * 4);
    for (let frame = 800; frame < clicks.length; frame += 4_000) clicks.fill(20_000, frame, frame + 80);
    await writeFile(join(root, file), encodeWave(clicks, 8_000, 1));
    expect(await adapter.estimate(root, file)).toMatchObject({ bpm: 120 });
    expect(decode).toHaveBeenCalledTimes(2);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
