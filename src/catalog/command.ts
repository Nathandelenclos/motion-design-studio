export class CommandError extends Error {
  constructor(
    readonly code: "invalid-input" | "not-found" | "forbidden" | "check-failed" | "internal",
    message: string,
  ) {
    super(message);
  }
}
