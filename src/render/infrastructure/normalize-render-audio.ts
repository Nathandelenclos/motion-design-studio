import { gainForLoudnessTarget, type LoudnessPreset, loudnessTargets } from "../../mix/index.js";
import { measureLoudness, runRenderFfmpeg } from "./check-artifacts.js";

export async function normalizeRenderAudio(
  video: string,
  mix: string,
  output: string,
  preset: LoudnessPreset,
) {
  const target = loudnessTargets[preset];
  const measured = await measureLoudness(mix);
  // AAC can raise true peak. Leave room and check the decoded export before publishing.
  const peakMarginDb = 0.2;
  let gain = gainForLoudnessTarget(measured, {
    ...target,
    truePeakDbtp: target.truePeakDbtp - peakMarginDb,
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    await runRenderFfmpeg([
      "-y", "-loglevel", "error", "-filter_threads", "1",
      "-protocol_whitelist", "file", "-i", video,
      "-protocol_whitelist", "file", "-i", mix,
      "-map", "0:v:0", "-map", "1:a:0",
      // Match the AAC encoder, bitrate and cutoff used by Remotion's H.264 export.
      "-c:v", "copy", "-c:a", "libfdk_aac", "-b:a", "320k", "-cutoff", "18000",
      "-threads:a", "1", "-af", `volume=${gain}dB`,
      "-movflags", "+faststart", output,
    ]);
    const encoded = await measureLoudness(output);
    if (encoded.truePeakDbtp === null || encoded.truePeakDbtp < target.truePeakDbtp) {
      if (measured.loudnessLufs !== null && encoded.loudnessLufs !== null &&
          gain < target.loudnessLufs - measured.loudnessLufs &&
          encoded.loudnessLufs < target.loudnessLufs - 1) {
        return `Loudness reached ${encoded.loudnessLufs.toFixed(2)} LUFS instead of ${target.loudnessLufs} LUFS because gain was limited by the ${target.truePeakDbtp} dBTP true peak ceiling.`;
      }
      return;
    }
    gain -= encoded.truePeakDbtp - target.truePeakDbtp + peakMarginDb;
  }
  throw new Error("The encoded mix exceeds the loudness preset's true peak ceiling.");
}
