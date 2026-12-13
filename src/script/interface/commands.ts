import { z } from "zod";
import { CommandError } from "../../catalog/command.js";
import { ScriptError } from "../application/ports/script-reader.js";
import { scriptSchema } from "../application/script-document.js";
import type { CheckScriptUseCase } from "../application/use-cases/check-script.js";

const inputSchema = z.strictObject({
  videoSlug: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
});

export function scriptCommand(checkScript: CheckScriptUseCase) {
  return {
    name: "script" as const,
    description: "Read and validate a video's script",
    inputSchema,
    outputSchema: scriptSchema,
    effects: ["read"] as const,
    cli: {
      positional: "videoSlug",
      usage: "script <video-slug> [--json]",
      flags: {},
      json: true,
    },
    async run(input: unknown, context: { projectRoot: string }) {
      const parsed = inputSchema.safeParse(input);
      if (!parsed.success) {
        throw new CommandError(
          "invalid-input",
          "Provide a video slug such as example or launch-demo.",
        );
      }
      try {
        return scriptSchema.parse(await checkScript.execute({ ...context, ...parsed.data }));
      } catch (error) {
        if (error instanceof ScriptError) throw new CommandError(error.code, error.message);
        throw new CommandError("internal", "Could not validate the script.");
      }
    },
    summarize(result: { scenes: readonly unknown[] }) {
      const count = result.scenes.length;
      return `Script is valid (${count} ${count === 1 ? "scene" : "scenes"}).`;
    },
  };
}
