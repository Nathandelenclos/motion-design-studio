import { z } from "zod";
import { RenderJobError, type StartRenderJobUseCase } from "../render/index.js";
import { CommandError, type StudioApproval } from "./command.js";

const outputSchema = z.strictObject({ id: z.templateLiteral([z.string().min(1), ":", z.int().positive()]) });

const refusal = {
  "stale-approval": "The render targets changed. Submit again.",
  "duplicate-target": "A render for this target is already active.",
  "queue-full": "The render queue is full.",
  "queue-closed": "The render queue is closed.",
};

export function renderStartCommand(start: StartRenderJobUseCase, videoSlug: z.ZodType<string>) {
  const inputSchema = z.strictObject({ videoSlug });
  return {
    name: "render-start" as const,
    description: "Queue a render using the saved video settings",
    effects: ["runs-code", "write-project-files"] as const,
    inputSchema,
    outputSchema,
    async run(value: unknown, approval?: StudioApproval) {
      const input = inputSchema.safeParse(value);
      if (!input.success) throw new CommandError("invalid-input", "Provide a valid video slug.");
      const result = await start.execute({ ...input.data, approvedRevision: approval?.approvedRevision }).catch((error: unknown) => {
        if (error instanceof RenderJobError) throw new CommandError("conflict", error.message);
        throw error;
      });
      if (result.ok) return outputSchema.parse({ id: result.id });
      if (result.reason === "confirmation-required") {
        const message = "Replace the existing render output or receipt?";
        await approval?.confirm?.(message, { targets: result.targets });
        throw new CommandError("confirmation-required", message, { currentRevision: result.currentRevision });
      }
      throw new CommandError("conflict", refusal[result.reason]);
    },
  };
}
