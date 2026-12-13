export interface ScriptReader {
  read(projectRoot: string, videoSlug: string): Promise<string>;
  checkProjectSchema(projectRoot: string, videoSlug: string, reference: string): Promise<void>;
}

export class ScriptError extends Error {
  constructor(
    readonly code: "not-found" | "forbidden" | "check-failed" | "internal",
    message: string,
  ) {
    super(message);
  }
}
