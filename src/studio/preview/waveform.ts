import { type LoadPreview, type PreviewMessage, waveformBins } from "../protocol.js";

type Samples = Pick<AudioBuffer, "length" | "sampleRate" | "numberOfChannels" | "getChannelData">;
type Waveform = Extract<PreviewMessage, { type: "waveform" }>;
const maxAudioBytes = 128 * 1024 * 1024;
const maxAudioSeconds = 600;

async function mediaDuration(url: string, signal: AbortSignal) {
  const media = new Audio();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
  deadline.throwIfAborted();
  let cancel: () => void = () => undefined;
  try {
    return await new Promise<number>((resolve) => {
      cancel = () => resolve(Number.NaN);
      deadline.addEventListener("abort", cancel, { once: true });
      media.preload = "metadata";
      media.onloadedmetadata = () => resolve(media.duration);
      media.onerror = cancel;
      media.src = url;
    });
  } finally {
    deadline.removeEventListener("abort", cancel);
    media.onloadedmetadata = null;
    media.onerror = null;
    media.removeAttribute("src");
    media.load();
  }
}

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
    let response: Response | undefined;
    try {
      const source = url(path);
      response = await fetch(source, { signal });
      const size = Number(response.headers.get("Content-Length"));
      if (response.ok && size > 0 && size <= maxAudioBytes) {
        const duration = await mediaDuration(source, signal);
        if (duration > 0 && duration <= maxAudioSeconds && !signal.aborted) {
          const context = new OfflineAudioContext(1, 1, 8_000);
          decoded = await context.decodeAudioData(await response.arrayBuffer());
        }
      }
    } catch {
      // Unsupported sources still have a placement on the timeline.
    } finally {
      if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => undefined);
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
