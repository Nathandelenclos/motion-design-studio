import type { BeatTiming } from "./beat-grid.js";

type MusicFit = Readonly<{
  samples: Int16Array;
  sampleRate: number;
  channels: number;
  durationSeconds: number;
  timing?: BeatTiming;
  beatsPerBar: number;
  mode: "trim" | "loop";
  boundary: "beat" | "bar";
}>;

export function fitMusic({
  samples, sampleRate, channels, durationSeconds, timing, beatsPerBar, mode, boundary,
}: MusicFit): { samples: Int16Array; offsetSeconds: number } {
  const length = Math.round(durationSeconds * sampleRate);
  const sourceLength = samples.length / channels;
  const loop = mode === "loop" && timing !== undefined;
  const beat = timing ? (60 * sampleRate) / timing.bpm : 0;
  const interval = beat * (boundary === "bar" ? beatsPerBar : 1);
  const first = Math.round((timing?.offsetSeconds ?? 0) * sampleRate);
  if (length < 1 || (timing && (!Number.isFinite(interval) || interval < 1 || first > sourceLength))) {
    throw new RangeError("No beat boundary fits the audio.");
  }
  const last = timing ? Math.ceil((sourceLength + 0.5 - first) / interval) - 1 : 0;
  const loopPeriod = last * interval;
  const end = timing
    ? Math.round(first + Math.max(0, Math.ceil((length - 0.5 - first) / interval)) * interval)
    : Math.min(length, sourceLength);
  const start = loop ? first : timing ? end - length : 0;
  if (loop ? loopPeriod < 1 : start < 0 || end > sourceLength) {
    throw new RangeError("The track is too short for this fit. Try looping on beats.");
  }

  const output = new Int16Array(length * channels);
  const offset = first - start;
  const audibleLength = loop ? length : end - start;
  const minimumFade = Math.max(1, Math.round(0.1 * sampleRate));
  const latestFade = Math.max(0, audibleLength - 1 - minimumFade);
  const fadeBoundary = timing ? offset + Math.floor((latestFade - offset) / interval) * interval : latestFade;
  const fadeStart = Math.max(0, Math.round(fadeBoundary));
  const trimFade = loop ? 0 : Math.round(0.005 * sampleRate);
  const seamFade = Math.min(Math.floor(loopPeriod / 2), Math.round(0.005 * sampleRate));
  let loopIndex = 0;
  let loopStart = 0;
  let previousLength = 0;
  let nextLoop = Math.round(loopPeriod);
  for (let frame = 0; frame < audibleLength; frame++) {
    if (loop && frame === nextLoop) {
      previousLength = nextLoop - loopStart;
      loopStart = nextLoop;
      loopIndex++;
      nextLoop = Math.round((loopIndex + 1) * loopPeriod);
    }
    const localFrame = frame - loopStart;
    const source = Math.min(sourceLength - 1, start + localFrame);
    const gain = Math.min(1, (audibleLength - 1 - frame) / Math.max(1, audibleLength - 1 - fadeStart),
      trimFade > 0 ? frame / trimFade : 1);
    const blending = loopIndex > 0 && seamFade > 1 && localFrame < seamFade;
    const angle = blending ? (Math.PI / 2) * localFrame / (seamFade - 1) : 0;
    for (let channel = 0; channel < channels; channel++) {
      const current = samples[source * channels + channel];
      // Reflect the outgoing tail through the seam so the beat's sample index stays fixed.
      const tail = Math.min(sourceLength - 1, start + previousLength - 1 - localFrame);
      const value = blending ? Math.cos(angle) * samples[tail * channels + channel] + Math.sin(angle) * current : current;
      output[frame * channels + channel] = Math.round(Math.max(-32_768, Math.min(32_767, value * gain)));
    }
  }
  const offsetSeconds = timing ? (((offset % beat) + beat) % beat) / sampleRate : 0;
  return { samples: output, offsetSeconds };
}
