import { z } from "zod";
import { CommandError } from "./command.js";

const revision = z.string().regex(/^[0-9a-f]{64}$/);
export const expectedRevision = revision.optional();
export const maxDocumentBytes = 1024 * 1024;

type WriteScope = {
  projectRoot: string;
  confirm?: (message: string) => Promise<boolean>;
};

export interface DocumentWriter {
  revision(projectRoot: string, path: string): Promise<string | null>;
  replace(
    projectRoot: string,
    path: string,
    observedRevision: string | null,
    contents: string,
  ): Promise<string>;
}

export function revisionConflict(path: string, currentRevision: string | null) {
  return new CommandError("conflict", `${path} changed. Read it again before writing.`, {
    currentRevision,
  });
}

const outputSchema = z.strictObject({ path: z.string(), revision });

export function documentWriteCommand<
  Name extends string,
  Input extends { expectedRevision?: string },
>(
  name: Name,
  description: string,
  inputSchema: z.ZodType<Input>,
  selectDocument: (input: Input) => { path: string; data: unknown },
  writer: DocumentWriter,
) {
  async function prepareWrite(raw: unknown, { projectRoot }: WriteScope) {
    const input = inputSchema.safeParse(raw);
    if (!input.success) {
      const field = input.error.issues[0]?.path.join(".");
      const name = field?.match(/^[a-zA-Z0-9.$-]+$/) ? ` (${field.slice(0, 100)})` : "";
      throw new CommandError("invalid-input", `Invalid document write input${name}.`);
    }
    const { path, data } = selectDocument(input.data);
    const contents = `${JSON.stringify(data, null, 2)}\n`;
    if (Buffer.byteLength(contents) > maxDocumentBytes) {
      throw new CommandError("invalid-input", "The document must be at most 1 MiB.");
    }
    const currentRevision = await writer.revision(projectRoot, path);
    return { path, contents, currentRevision, expected: input.data.expectedRevision };
  }

  return {
    name,
    description,
    inputSchema,
    outputSchema,
    effects: ["write-project-files"] as const,
    cli: {
      usage: `${name} --input-json <object|-> [--json]`,
      flags: { "input-json": { type: "string" as const } },
      json: true,
    },
    async prepare(raw: unknown, scope: WriteScope) {
      const { path, currentRevision } = await prepareWrite(raw, scope);
      return { path, currentRevision };
    },
    async run(raw: unknown, scope: WriteScope) {
      const { path, contents, currentRevision, expected } = await prepareWrite(raw, scope);
      if (expected !== undefined && expected !== currentRevision) {
        throw revisionConflict(path, currentRevision);
      }
      if (currentRevision !== null) {
        const accepted = scope.confirm
          ? await scope.confirm(`Replace ${path} at revision ${currentRevision}?`)
          : expected !== undefined;
        if (!accepted) {
          throw new CommandError("confirmation-required", `Replacement of ${path} needs approval.`, {
            currentRevision,
          });
        }
      }
      return outputSchema.parse({
        path,
        revision: await writer.replace(scope.projectRoot, path, currentRevision, contents),
      });
    },
  };
}
