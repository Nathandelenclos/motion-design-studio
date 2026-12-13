import { gainForLoudnessTarget, type LoudnessPreset, loudnessTargets } from "../../mix/index.js";
import { measureLoudness, runRenderFfmpeg } from "./check-artifacts.js";

export async function normalizeRenderAudio(
  video: string,
  mix: string,
  output: string,
  preset: LoudnessPreset,
) {
  const target = loudnessTargets[preset];
  // AAC can raise true peak. Leave room and check the decoded export before publishing.
  const peakMarginDb = 0.2;
  let gain = gainForLoudnessTarget(await measureLoudness(mix), {
    ...target,
    truePeakDbtp: target.truePeakDbtp - peakMarginDb,
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    await runRenderFfmpeg([
      "-y", "-loglevel", "error", "-filter_threads", "1",
      "-protocol_whitelist", "file", "-i", video,
      "-protocol_whitelist", "file", "-i", mix,
      "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
      "-threads:a", "1", "-af", `volume=${gain}dB`,
      "-movflags", "+faststart", output,
    ]);
    const encoded = await measureLoudness(output);
    if (encoded.truePeakDbtp === null || encoded.truePeakDbtp < target.truePeakDbtp) return;
    gain -= encoded.truePeakDbtp - target.truePeakDbtp + peakMarginDb;
  }
  throw new Error("The encoded mix exceeds the loudness preset's true peak ceiling.");
}
