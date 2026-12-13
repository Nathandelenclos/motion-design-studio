import { narrationWords, type WordTiming } from "./word-timing.js";

export type Caption = Readonly<{
  text: string;
  startSeconds: number;
  endSeconds: number;
}>;

export function recordedWordTimings(timings: readonly WordTiming[] | undefined) {
  return timings?.length ? timings : undefined;
}

export function estimateWordTimings(narration: string, durationSeconds: number): WordTiming[] {
  const words = narrationWords(narration);
  return words.map(({ segment: word }, index) => ({
    word,
    startSeconds: durationSeconds * (index / words.length),
    endSeconds: durationSeconds * ((index + 1) / words.length),
  }));
}

export function captionsForScene(
  narration: string,
  wordTimings: readonly WordTiming[],
  scene: { startSeconds: number; endSeconds: number },
): Caption[] {
  const words = narrationWords(narration);
  const offsets = words.map(({ index }, position) => {
    if (position === 0) return 0;
    const previous = words[position - 1];
    const previousEnd = previous.index + previous.segment.length;
    const gap = narration.slice(previousEnd, index);
    // Keep trailing punctuation with the preceding word and prefixes after whitespace with the next.
    const whitespace = gap.search(/\s(?=\S*$)/u);
    return whitespace < 0 ? index : previousEnd + whitespace;
  });
  const captions: Caption[] = [];
  let first = 0;
  const appendCaption = (next: number) => {
    captions.push({
      text: narration.slice(offsets[first], offsets[next]).trim().replace(/\s+/gu, " "),
      startSeconds: scene.startSeconds + wordTimings[first].startSeconds,
      endSeconds: Math.min(scene.startSeconds + wordTimings[next - 1].endSeconds, scene.endSeconds),
    });
  };
  for (let next = 1; next < wordTimings.length; next++) {
    if (next - first < 6 && wordTimings[next].startSeconds - wordTimings[next - 1].endSeconds < 0.5) continue;
    appendCaption(next);
    first = next;
  }
  if (wordTimings.length > 0) appendCaption(wordTimings.length);
  return captions;
}
