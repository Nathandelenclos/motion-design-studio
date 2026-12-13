import { estimateBeatTiming } from "../../domain/beat-grid.js";
import { fitMusic } from "../../domain/fit-music.js";
import { encodeWave } from "../encode-wave.js";
import type { MusicBedDocument, MusicTrack } from "../music-library.js";
import type { MusicAudio, MusicAudioFiles } from "../ports/music-audio.js";

export const maxMusicSeconds = 600;

export function trackBeatTiming(track: MusicTrack, audio?: MusicAudio) {
  if (track.bpm !== undefined) return { bpm: track.bpm, offsetSeconds: track.beatOffsetSeconds ?? 0 };
  if (!audio) return undefined;
  const estimated = estimateBeatTiming(audio.samples, audio.sampleRate, audio.channels);
  return estimated && { ...estimated, offsetSeconds: track.beatOffsetSeconds ?? estimated.offsetSeconds };
}

export class FitMusicUseCase {
  constructor(private readonly files: MusicAudioFiles) {}

  async execute({ projectRoot, track, trackId, fps, durationInFrames, boundary, mode }: {
    projectRoot: string;
    track: MusicTrack;
    trackId: string;
    fps: number;
    durationInFrames: number;
    boundary: "beat" | "bar";
    mode: "trim" | "loop";
  }): Promise<MusicBedDocument> {
    const durationSeconds = durationInFrames / fps;
    if (durationSeconds <= 0 || durationSeconds > maxMusicSeconds) {
      throw new RangeError("Music fitting supports videos up to ten minutes.");
    }
    const audio = await this.files.decode(projectRoot, track.file);
    const timing = trackBeatTiming(track, audio);
    const { samples, offsetSeconds } = fitMusic({
      ...audio, timing, durationSeconds, mode, boundary, beatsPerBar: track.beatsPerBar ?? 4,
    });
    const file = await this.files.publishFit(projectRoot, encodeWave(samples, audio.sampleRate, audio.channels));
    return {
      trackId, startSeconds: 0, endSeconds: durationSeconds, volume: 1, fadeInSeconds: 0, fadeOutSeconds: 0,
      fit: {
        file, fps, durationInFrames, mode, boundary,
        ...(timing && { bpm: timing.bpm, firstBeatSeconds: offsetSeconds }),
      },
    };
  }
}
