export const studioPipelineSteps = ["script", "voice", "music", "review", "render"] as const;

type StudioPipelineStep = (typeof studioPipelineSteps)[number];
type PipelineState = "fresh" | "stale" | "missing";

export function summarizeVideoStatus(
  videoSlug: string,
  steps: readonly { step: string; state: PipelineState }[],
) {
  function stateFor(name: StudioPipelineStep): PipelineState {
    const matches = steps.filter(({ step }) => step === name);
    if (matches.some(({ state }) => state === "missing")) return "missing";
    if (matches.some(({ state }) => state === "stale")) return "stale";
    return "fresh";
  }

  const states = {
    script: stateFor("script"),
    voice: stateFor("voice"),
    music: stateFor("music"),
    review: stateFor("review"),
    render: stateFor("render"),
  };
  return {
    videoSlug,
    ...states,
    nextStep: studioPipelineSteps.find((step) => states[step] !== "fresh") ?? null,
  };
}

export function musicFreshness(
  validVideo: boolean,
  hasMusicBeds: boolean,
  invalidMusic: boolean,
  fitIssue?: { state: "stale" | "missing"; trackId: string },
) {
  if (invalidMusic) return { state: "stale", reason: "Fix the music bed or its track in the library." } as const;
  if (!validVideo) return { state: "missing", reason: "Music placement needs valid video settings and script." } as const;
  if (fitIssue) return {
    state: fitIssue.state,
    reason: `The fit for "${fitIssue.trackId}" is ${fitIssue.state}. Fit the track again and update the music bed.`,
  };
  return {
    state: "fresh",
    reason: hasMusicBeds ? "The music beds passed placement and library checks." : "This video has no music beds.",
  } as const;
}

export function duckingFreshness(
  validVideo: boolean,
  hasMusicBeds: boolean,
  themeValid: boolean,
  narrationReady: boolean,
) {
  if (!validVideo) return { state: "missing", reason: "Ducking needs valid music placement and narration timing." } as const;
  if (!hasMusicBeds) return { state: "fresh", reason: "This video has no music to duck." } as const;
  if (!themeValid) return { state: "stale", reason: "The theme's ducking settings could not be validated." } as const;
  if (!narrationReady) return { state: "stale", reason: "Ducking needs current narration timing." } as const;
  return { state: "fresh", reason: "Ducking uses the current theme and narration timing." } as const;
}

export function reviewFreshness(review: { revision: string | null; comments: readonly unknown[] } | null) {
  if (!review) return { state: "stale", reason: "The comment history could not be read." } as const;
  if (review.comments.length) return { state: "stale", reason: "The video has open frame comments." } as const;
  if (review.revision) return { state: "fresh", reason: "All recorded frame comments are resolved." } as const;
  return { state: "missing", reason: "No frame review has been recorded." } as const;
}
