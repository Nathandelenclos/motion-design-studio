import { describe, expect, it } from "vitest";
import { estimateBeatTiming, snapToBeat } from "./beat-grid.js";
import { fitMusic } from "./fit-music.js";

const rate = 48_000;
const tone = (length: number, frequency: number) => Int16Array.from(
  { length }, (_, index) => Math.round(12_000 * Math.sin(2 * Math.PI * frequency * index / rate)),
);

function clicks(bpm: number, delay: number, seconds: number, eighths = false) {
  const samples = new Int16Array(rate * seconds);
  for (let index = 0; ; index++) {
    const start = Math.round(rate * (delay + index * 60 / bpm / (eighths ? 2 : 1)));
    if (start >= samples.length) break;
    samples.fill(eighths && index % 2 ? 10_000 : 22_000, start, start + rate / 100);
  }
  return samples;
}

describe("beat grid", () => {
  it("rejects steady tones and seeded white noise", () => {
    let seed = 42;
    const noise = Int16Array.from({ length: 10 * rate }, () => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return (seed >>> 16) - 32_768;
    });
    expect(estimateBeatTiming(tone(10 * rate, 440), rate, 1)).toBeUndefined();
    expect(estimateBeatTiming(noise, rate, 1)).toBeUndefined();
  });

  it.each([160, 174, 180])("keeps the click tempo at %i BPM", (bpm) => {
    expect(estimateBeatTiming(clicks(bpm, 0.1, 16), rate, 1)?.bpm).toBeCloseTo(bpm, 0);
  });

  it("uses the accents to place 90 BPM eighth notes on the beat", () => {
    const timing = estimateBeatTiming(clicks(90, 0.12, 16, true), rate, 1);
    expect(timing?.bpm).toBeCloseTo(90, 0);
    expect(timing?.offsetSeconds).toBeCloseTo(0.12, 2);
  });

  it("keeps the first beat and ten-minute phase after a silent introduction", () => {
    const timing = estimateBeatTiming(clicks(128, 10.23, 600), rate, 1);
    expect(timing?.offsetSeconds).toBeCloseTo(10.23, 2);
    const beats = 1_250;
    expect(Math.abs((timing?.offsetSeconds ?? 0) + beats * 60 / (timing?.bpm ?? 1) - (10.23 + beats * 60 / 128))).toBeLessThan(1 / 30);
  });

  it("finds 120 BPM with a delayed first beat in generated audio", () => {
    const samples = new Int16Array(8_000 * 8);
    for (let beat = 800; beat < samples.length; beat += 4_000) {
      samples.fill(20_000, beat, beat + 80);
    }
    expect(estimateBeatTiming(samples, 8_000, 1)).toEqual({ bpm: 120, offsetSeconds: 0.1 });
  });

  it("estimates tempos between analysis blocks without drifting over 30 seconds", () => {
    const sampleRate = 8_000;
    const samples = new Int16Array(sampleRate * 30);
    for (let beat = 0; ; beat++) {
      const start = Math.round(sampleRate * (0.1 + beat * 60 / 128));
      if (start >= samples.length) break;
      samples.fill(20_000, start, start + 80);
    }
    const timing = estimateBeatTiming(samples, sampleRate, 1);
    expect(timing?.bpm).toBeCloseTo(128, 1);
  });

  it("snaps a scene cut or marker to the nearest beat inside its music bed", () => {
    const grid = [{ firstFrame: 3, framesPerBeat: 15, endFrame: 50 }];
    expect(snapToBeat(20, grid)).toBe(18);
    expect(snapToBeat(0, grid)).toBe(3);
    expect(snapToBeat(12, [])).toBe(12);
  });
});

describe("music fit", () => {
  it("loops on the bar and produces exactly 30 seconds with a silent final sample", () => {
    const source = Int16Array.from({ length: 450 }, (_, index) => 1_000 + index);
    const input = {
      samples: source, sampleRate: 100, channels: 1, durationSeconds: 30,
      timing: { bpm: 120, offsetSeconds: 0 }, beatsPerBar: 4, mode: "loop", boundary: "bar",
    } as const;
    const { samples } = fitMusic(input);
    expect(samples).toHaveLength(3_000);
    for (const seam of [400, 800, 1_200, 1_600, 2_000, 2_400]) {
      expect(samples[seam - 1]).toBe(source[399]);
      expect(samples[seam + 1]).toBe(source[1]);
    }
    expect(samples.at(-1)).toBe(0);
    expect(samples).toEqual(fitMusic(input).samples);
  });

  it("crossfades a tone across each seam without moving the seam or the output end", () => {
    const samples = tone(rate * 4, 220.3);
    const options = {
      samples, sampleRate: rate, channels: 1, durationSeconds: 10,
      timing: { bpm: 128, offsetSeconds: 0 }, beatsPerBar: 4, mode: "loop", boundary: "bar",
    } as const;
    const fitted = fitMusic(options).samples;
    const seam = Math.round(8 * 60 / 128 * rate);
    expect(Math.abs(fitted[seam] - fitted[seam - 1])).toBeLessThan(400);
    expect(fitted[seam + 500]).toBe(samples[500]);
    expect(fitted).toHaveLength(rate * 10);
    const repeated = fitMusic(options).samples;
    expect(fitted.every((sample, index) => sample === repeated[index])).toBe(true);
  });

  it("fades for at least 100 ms when the last bar is very close to the end", () => {
    const { samples } = fitMusic({
      samples: new Int16Array(rate * 4).fill(10_000), sampleRate: rate, channels: 1,
      durationSeconds: 30, timing: { bpm: 120.01, offsetSeconds: 0 },
      beatsPerBar: 4, mode: "loop", boundary: "bar",
    });
    expect(samples[samples.length - Math.round(rate * 0.05)]).toBeLessThan(9_000);
    expect(samples.at(-1)).toBe(0);
  });

  it("trims to the first qualifying beat and aligns the grid with the excerpt", () => {
    const source = Int16Array.from({ length: 400 }, (_, index) => 1_000 + index);
    const { samples, offsetSeconds } = fitMusic({
      samples: source, sampleRate: 100, channels: 1, durationSeconds: 1.7,
      timing: { bpm: 120, offsetSeconds: 0 }, beatsPerBar: 4, mode: "trim", boundary: "beat",
    });
    expect(samples).toHaveLength(170);
    expect(samples[0]).toBe(0);
    expect(samples[1]).toBe(source[31]);
    expect(offsetSeconds).toBeCloseTo(0.2);
  });
});
