export class CommandError extends Error {
  constructor(
    readonly code:
      | "invalid-input"
      | "not-found"
      | "forbidden"
      | "check-failed"
      | "internal"
      | "confirmation-required"
      | "conflict"
      | "provider-failed"
      | "provider-outcome-uncertain"
      | "cancelled",
    message: string,
    readonly details?: { currentRevision: string | null },
  ) {
    super(message);
  }
}
