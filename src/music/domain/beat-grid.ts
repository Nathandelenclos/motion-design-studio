export type BeatTiming = Readonly<{ bpm: number; offsetSeconds: number }>;
export type BeatGrid = Readonly<{ firstFrame: number; framesPerBeat: number; endFrame: number }>;

export function snapToBeat(frame: number, grids: readonly BeatGrid[]): number {
  let nearest: number | undefined;
  for (const { firstFrame, framesPerBeat, endFrame } of grids) {
    const last = Math.ceil((endFrame - 0.5 - firstFrame) / framesPerBeat) - 1;
    if (last < 0) continue;
    const index = Math.max(0, Math.min(last, Math.floor((frame - firstFrame) / framesPerBeat)));
    const left = Math.round(firstFrame + index * framesPerBeat);
    const right = Math.round(firstFrame + Math.min(last, index + 1) * framesPerBeat);
    const beat = Math.abs(frame - left) <= Math.abs(frame - right) ? left : right;
    const distance = Math.abs(frame - beat);
    if (nearest === undefined || distance < Math.abs(frame - nearest) ||
        (distance === Math.abs(frame - nearest) && beat < nearest)) nearest = beat;
  }
  return nearest ?? frame;
}

export function estimateBeatTiming(
  samples: Int16Array,
  sampleRate: number,
  channels: number,
): BeatTiming | undefined {
  const blockFrames = Math.round(sampleRate / 100);
  const blocksPerSecond = sampleRate / blockFrames;
  const rises: number[] = [];
  const energies: number[] = [];
  let previous = 0;
  let peakEnergy = 0;
  for (let start = 0; start + blockFrames * channels <= samples.length; start += blockFrames * channels) {
    let energy = 0;
    for (let index = start; index < start + blockFrames * channels; index++) energy += Math.abs(samples[index]);
    energies.push(energy);
    rises.push(Math.max(0, energy - previous));
    peakEnergy = Math.max(peakEnergy, energy);
    previous = energy;
  }

  // Reject small fluctuations in steady audio before testing rhythmic repetition.
  const peaks = rises.flatMap((rise, index) =>
    rise > 0 && rise >= 0.18 * peakEnergy && rise > (rises[index - 1] ?? 0) &&
      rise >= (rises[index + 1] ?? 0) ? [{
        index,
        rise: Math.max(rise, (energies[index - 1] ?? 0) + energies[index] + (energies[index + 1] ?? 0) -
          3 * (energies[index - 2] ?? 0)),
      }] : []);
  if (peaks.length < 4) return undefined;
  const minLag = Math.floor(blocksPerSecond / 3);
  const maxLag = Math.ceil(60 * blocksPerSecond / 70);
  const pairs = new Float64Array(maxLag + 3);
  let energy = 0;
  for (const [position, peak] of peaks.entries()) {
    energy += peak.rise ** 2;
    for (let next = position + 1; next < peaks.length; next++) {
      const lag = peaks[next].index - peak.index;
      if (lag > maxLag + 2) break;
      pairs[lag] += peak.rise * peaks[next].rise;
    }
  }

  // Adjacent lag bins share evidence for periods that fall between analysis blocks.
  const scores = Array.from({ length: maxLag + 2 }, (_, lag) =>
    (pairs[lag - 1] ?? 0) + pairs[lag] + pairs[lag + 1]);
  const strongest = Math.max(...scores.slice(minLag, maxLag + 1));
  if (strongest < 0.45 * energy) return undefined;
  const lag = scores.findIndex((score, index) => index >= minLag && index <= maxLag &&
    score >= 0.96 * strongest && score >= scores[index - 1] && score >= scores[index + 1]);
  if (lag < 0) return undefined;
  const periodGuess = lag + (pairs[lag + 1] - pairs[lag - 1]) / scores[lag];

  const first = peaks[0].index;
  const seed = peaks.find((peak) => peak.index < first + periodGuess && peak.rise >= 0.6 * peakEnergy) ?? peaks[0];
  const window = periodGuess / 6;
  let expected = seed.index;
  let beat = 0;
  let sumBeats = 0;
  let sumPositions = 0;
  let sumSquares = 0;
  let sumProducts = 0;
  let count = 0;
  let index = 0;
  while (expected <= peaks[peaks.length - 1].index + window) {
    while (index < peaks.length && peaks[index].index < expected - window) index++;
    let peak = peaks[index];
    if (peak && peak.index <= expected + window) {
      while (index + 1 < peaks.length && peaks[index + 1].index <= expected + window) {
        index++;
        if (peaks[index].rise > peak.rise) peak = peaks[index];
      }
      count++;
      sumBeats += beat;
      sumPositions += peak.index;
      sumSquares += beat ** 2;
      sumProducts += beat * peak.index;
      expected = peak.index;
      index++;
    }
    beat++;
    expected += periodGuess;
  }
  if (count < 4 || count < 0.6 * beat) return undefined;
  const period = (count * sumProducts - sumBeats * sumPositions) / (count * sumSquares - sumBeats ** 2);
  const offset = Math.max(0, (sumPositions - period * sumBeats) / count);
  return { bpm: 60 * blocksPerSecond / period, offsetSeconds: offset / blocksPerSecond };
}
