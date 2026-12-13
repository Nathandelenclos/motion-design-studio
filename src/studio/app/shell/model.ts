import type { Video, VideoStatus } from "../client.js";

type Screen = "Home" | "Video" | "Render" | "Settings";
export type Route = { screen: Screen; videoId?: string };
type NextStep = VideoStatus["nextStep"];
export type StatusRead = { route: Route; revision: number; step: NextStep };
export type ShellAction = { label: string } & ({ href: string } | { focus: string });
type VideoLink = Pick<Video, "id" | "title">;

export function readRoute(hash: string): Route {
  if (hash === "#render") return { screen: "Render" };
  if (hash === "#settings") return { screen: "Settings" };
  const video = hash.match(/^#video\/(.+)$/)?.[1];
  if (!video) return { screen: hash === "#video" ? "Video" : "Home" };
  try {
    return { screen: "Video", videoId: decodeURIComponent(video) };
  } catch {
    return { screen: "Video" };
  }
}

export function currentStep(status: StatusRead | undefined, route: Route | undefined, revision: number) {
  return status?.route === route && status?.revision === revision ? status.step : null;
}

export const videoHref = (id: string) => `#video/${encodeURIComponent(id)}`;
const steps: Record<NonNullable<NextStep>, ShellAction> = {
  script: { label: "Review script", focus: "script-title" },
  voice: { label: "Ask agent about voice", focus: "agent-request" },
  music: { label: "Ask agent about music", focus: "agent-request" },
  review: { label: "Review comments", focus: "comments-title" },
  render: { label: "Open Render", href: "#render" },
};

export function shellAction(
  screen: Screen, videoId: string | undefined, last: VideoLink | undefined,
  first: VideoLink | undefined, nextStep: NextStep = null,
): ShellAction | undefined {
  if (screen === "Home") {
    if (last) return { label: `Continue ${last.title}`, href: videoHref(last.id) };
    return first ? { label: "Choose a video", href: "#video" } : undefined;
  }
  if (screen === "Video") {
    if (videoId) return nextStep ? steps[nextStep] : { label: "Review video", focus: "preview-title" };
    if (first) return { label: "Choose a video", focus: "videos" };
  } else {
    const resume = last ?? first;
    if (resume) return { label: "Back to video", href: videoHref(resume.id) };
  }
  return { label: "Back to Home", href: "#project" };
}

const usd = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: 6,
});

export function budgetDisplay({ spent, budget }: { spent: number; budget: number | null }) {
  const amount = usd.format(spent / 1_000_000);
  return {
    text: budget === null ? `${amount} spent · No budget set` :
      `${amount} / ${budget === 0 ? "$0" : usd.format(budget / 1_000_000)}`,
    fill: budget ? Math.min(1, spent / budget) : null,
  };
}
