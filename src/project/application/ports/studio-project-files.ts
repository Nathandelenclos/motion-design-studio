export type StudioCommandTrace = Readonly<{
  invocation: string;
  command: string;
  decision: "accepted" | "refused";
  outcome: number;
}>;

export type StudioProjectChange = "scene" | "data" | "comments";

export interface StudioProjectFiles {
  read(path: "motion.json" | "theme/tokens.json" | "theme/sounds.json"): Promise<unknown>;
  record(trace: StudioCommandTrace): Promise<void>;
  watch(onChange: (change: StudioProjectChange) => void, signal: AbortSignal): void;
}
