import { narrationWords, type WordTiming } from "./word-timing.js";

export type Caption = Readonly<{
  text: string;
  startSeconds: number;
  endSeconds: number;
}>;

export function estimateWordTimings(narration: string, durationSeconds: number): WordTiming[] {
  const words = narrationWords(narration);
  return words.map(({ segment: word }, index) => ({
    word,
    startSeconds: durationSeconds * (index / words.length),
    endSeconds: durationSeconds * ((index + 1) / words.length),
  }));
}

export function captionsForScene(
  wordTimings: readonly WordTiming[],
  scene: { startSeconds: number; endSeconds: number },
): Caption[] {
  const captions: Caption[] = [];
  let words: string[] = [];
  let startSeconds = 0;
  let endSeconds = 0;
  const appendCaption = () => {
    captions.push({
      text: words.join(" "),
      startSeconds: scene.startSeconds + startSeconds,
      endSeconds: Math.min(scene.startSeconds + endSeconds, scene.endSeconds),
    });
  };
  for (const timing of wordTimings) {
    if (words.length === 6 || (words.length > 0 && timing.startSeconds - endSeconds >= 0.5)) {
      appendCaption();
      words = [];
    }
    if (words.length === 0) startSeconds = timing.startSeconds;
    words.push(timing.word);
    endSeconds = timing.endSeconds;
  }
  if (words.length > 0) appendCaption();
  return captions;
}
