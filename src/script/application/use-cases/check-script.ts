import {
  createScript,
  emptyScriptMessage,
  type Script,
  ScriptValidationError,
} from "../../domain/script.js";
import { ScriptError, type ScriptReader } from "../ports/script-reader.js";
import { scriptSchema } from "../script-document.js";

type ScriptScope = {
  projectRoot: string;
  videoSlug: string;
  requireProjectSchema?: boolean;
};

export class CheckScriptUseCase {
  constructor(private readonly reader: ScriptReader) {}

  async execute(input: ScriptScope): Promise<Script & { readonly $schema: string }> {
    const source = await this.reader.read(input.projectRoot, input.videoSlug);
    return this.validateRead(source, input);
  }

  async validateRead(source: string, input: ScriptScope): Promise<Script & { readonly $schema: string }> {
    let document: unknown;
    try {
      document = JSON.parse(source);
    } catch {
      throw new ScriptError("check-failed", "The script is not valid JSON.");
    }

    const script = validateScriptDocument(document);
    if (input.requireProjectSchema) {
      await this.reader.checkProjectSchema(input.projectRoot, input.videoSlug, script.$schema);
    }
    return script;
  }
}

export function validateScriptDocument(
  document: unknown,
): Script & { readonly $schema: string } {
  const parsed = scriptSchema.safeParse(document);
  if (!parsed.success) {
    const diagnostics = parsed.error.issues.flatMap((issue) => {
      const [section, index, field] = issue.path;
      const location =
        typeof index === "number"
          ? `Scene ${index + 1}${field ? `: ${String(field)}` : ""}`
          : section
            ? String(section)
            : "Script";
      if (issue.code === "unrecognized_keys") {
        return issue.keys.map((key) => {
          const escapedKey = JSON.stringify(key.slice(0, 64)).replace(
            /[\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
            (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
          );
          return `${location} contains an unknown field ${escapedKey}.`;
        });
      }
      if (issue.code === "too_small" && section === "scenes" && issue.origin === "array") {
        return emptyScriptMessage;
      }
      return `${location} is invalid.`;
    });
    throw new ScriptError("check-failed", diagnostics.slice(0, 20).join("\n"));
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
