import { recordedWordTimings } from "./caption.js";
import type { WordTiming } from "./word-timing.js";

type Clip = {
  request: { narration: string };
  wordTimings: readonly WordTiming[];
};

export function hasNarration(narration: string): boolean {
  return narration.trim().length > 0;
}

export function narrationTextChanged(saved: string | undefined, narration: string): boolean {
  return saved !== undefined && saved !== narration;
}

export function currentNarration<T extends { request: { narration: string } }>(
  clip: T | undefined,
  narration: string,
): T | undefined {
  return clip && hasNarration(narration) && !narrationTextChanged(clip.request.narration, narration)
    ? clip : undefined;
}

function clipFreshness(
  narration: string,
  artifact: { revision: string | null; clip?: Clip } | undefined,
) {
  if (!artifact) return { state: "stale", reason: "The narration artifacts could not be read." } as const;
  if (!artifact.clip) {
    return artifact.revision === null
      ? { state: "missing", reason: "There is no narration clip." } as const
      : { state: "stale", reason: "The narration clip or its metadata failed verification." } as const;
  }
  if (!currentNarration(artifact.clip, narration)) {
    return { state: "stale", reason: "The scene's narration changed." } as const;
  }
  return { state: "fresh", reason: "The narration clip matches the scene." } as const;
}

export function narrationFreshness(
  narration: string,
  artifact: { revision: string | null; clip?: Clip } | undefined,
) {
  const scriptTiming = { state: "fresh", reason: "Timing uses the script's target duration." } as const;
  if (!hasNarration(narration)) {
    const silent = { state: "fresh", reason: "The scene is silent." } as const;
    return { voice: silent, captions: silent, timing: scriptTiming };
  }
  const voice = clipFreshness(narration, artifact);
  if (voice.state !== "fresh") return { voice, captions: voice, timing: voice };
  return {
    voice,
    captions: {
      state: "fresh",
      reason: recordedWordTimings(artifact?.clip?.wordTimings)
        ? "Captions use the clip's recorded word timings."
        : "Captions use estimated word timings from the current clip.",
    },
    timing: { state: "fresh", reason: "Timing uses the current clip and the target duration." },
  } as const;
}
