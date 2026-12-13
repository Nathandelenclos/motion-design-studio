export const exampleLoopBpm = 80;
export const exampleLoopDurationSeconds = (4 * 60) / exampleLoopBpm;
export const exampleLoopSampleRate = 24_000;

const notePeriods = [92, 73, 61, 73, 82, 69, 55, 69];

export function synthesizeExampleLoop(): Int16Array {
  const samples = new Int16Array(exampleLoopDurationSeconds * exampleLoopSampleRate);
  const samplesPerNote = samples.length / notePeriods.length;

  for (const [note, period] of notePeriods.entries()) {
    for (let offset = 0; offset < samplesPerNote; offset++) {
      const phase = (offset % period) / period;
      const triangle = 4 * Math.abs(phase - 0.5) - 1;
      const envelope = Math.min(1, offset / 240, (samplesPerNote - 1 - offset) / 3_600);
      samples[note * samplesPerNote + offset] = Math.round(triangle * envelope * 8_000);
    }
  }

  return samples;
}
