import {
  createScript,
  emptyScriptMessage,
  type Script,
  ScriptValidationError,
} from "../../domain/script.js";
import { ScriptError, type ScriptReader } from "../ports/script-reader.js";
import { scriptSchema } from "../script-document.js";

export class CheckScriptUseCase {
  constructor(private readonly reader: ScriptReader) {}

  async execute(input: {
    projectRoot: string;
    videoSlug: string;
  }): Promise<Script & { readonly $schema: string }> {
    const source = await this.reader.read(input.projectRoot, input.videoSlug);
    let document: unknown;
    try {
      document = JSON.parse(source);
    } catch {
      throw new ScriptError("check-failed", "The script is not valid JSON.");
    }

    const parsed = scriptSchema.safeParse(document);
    if (!parsed.success) {
      const diagnostics = parsed.error.issues.slice(0, 20).flatMap((issue) => {
        const [section, index, field] = issue.path;
        const location =
          typeof index === "number"
            ? `Scene ${index + 1}${field ? `: ${String(field)}` : ""}`
            : section
              ? String(section)
              : "Script";
        if (issue.code === "unrecognized_keys") {
          return issue.keys.map(
            (key) => `${location} contains an unknown field ${JSON.stringify(key.slice(0, 64))}.`,
          );
        }
        if (issue.code === "too_small" && section === "scenes" && issue.origin === "array") {
          return emptyScriptMessage;
        }
        return `${location} is invalid.`;
      });
      throw new ScriptError("check-failed", diagnostics.join("\n"));
    }
    const { $schema, scenes } = parsed.data;
    try {
      return { $schema, ...createScript(scenes) };
    } catch (error) {
      if (!(error instanceof ScriptValidationError)) throw error;
      const message =
        error.sceneNumber !== undefined
          ? `Scene ${error.sceneNumber}: ${error.message}`
          : error.message;
      throw new ScriptError("check-failed", message);
    }
  }
}
