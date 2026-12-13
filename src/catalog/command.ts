export class CommandError extends Error {
  constructor(
    readonly code: "invalid-input" | "not-found" | "forbidden" | "check-failed" | "confirmation-required" | "conflict" | "internal",
    message: string,
    readonly details?: { currentRevision: string | null },
  ) {
    super(message);
  }
}
