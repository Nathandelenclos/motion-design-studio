import { type LoadPreview, type PreviewMessage, waveformBins } from "../protocol.js";

type Samples = Pick<AudioBuffer, "length" | "sampleRate" | "numberOfChannels" | "getChannelData">;
type Waveform = Extract<PreviewMessage, { type: "waveform" }>;
const maxAudioBytes = 64 * 1024 * 1024;

export function waveformPeaks(audio: Samples, seconds: number, bins = waveformBins): number[] {
  const samples = Math.ceil(seconds * audio.sampleRate);
  const peaks = Array.from({ length: Math.min(samples, bins) }, () => 0);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const values = audio.getChannelData(channel);
    for (let bin = 0; bin < peaks.length; bin++) {
      const start = Math.floor((bin * samples) / peaks.length);
      const end = Math.min(audio.length, Math.floor(((bin + 1) * samples) / peaks.length));
      for (let sample = start; sample < end; sample++) {
        const amplitude = Math.abs(values[sample]);
        if (amplitude > peaks[bin]) peaks[bin] = Math.min(1, amplitude);
      }
    }
  }
  return peaks;
}

export async function readWaveforms(
  { audio, fps }: Pick<LoadPreview, "audio" | "fps">,
  url: (path: string) => string,
  reply: (message: Waveform) => void,
  signal: AbortSignal,
) {
  if (!audio.length) return;
  const clipsByPath = new Map<string, number[]>();
  for (const [clip, { path }] of audio.entries()) {
    const clips = clipsByPath.get(path) ?? [];
    clips.push(clip);
    clipsByPath.set(path, clips);
  }
  for (const [path, clips] of clipsByPath) {
    if (signal.aborted) return;
    let decoded: AudioBuffer | undefined;
    try {
      const response = await fetch(url(path), { signal });
      const size = Number(response.headers.get("Content-Length"));
      if (response.ok && size > 0 && size <= maxAudioBytes) {
        const context = new OfflineAudioContext(1, 1, 8_000);
        decoded = await context.decodeAudioData(await response.arrayBuffer());
      } else {
        await response.body?.cancel();
      }
    } catch {
      // An unavailable or unsupported clip can still be placed on the timeline.
    }
    if (signal.aborted) return;
    for (const clip of clips) {
      reply({
        type: "waveform",
        clip,
        peaks: decoded ? waveformPeaks(decoded, audio[clip].duration / fps) : null,
      });
    }
  }
}
