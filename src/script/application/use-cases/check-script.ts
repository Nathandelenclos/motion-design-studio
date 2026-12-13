import type { Script } from "../../domain/script.js";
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
      const diagnostics = parsed.error.issues.slice(0, 20).map(({ path, code }) => {
        const [section, index, field] = path;
        const location =
          typeof index === "number"
            ? `Scene ${index + 1}${field ? `: ${String(field)}` : ""}`
            : section
              ? String(section)
              : "Script";
        const problem = code === "unrecognized_keys" ? "contains an unknown field" : "is invalid";
        return `${location} ${problem}.`;
      });
      throw new ScriptError("check-failed", diagnostics.join("\n"));
    }
    return parsed.data;
  }
}
