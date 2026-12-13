import { z } from "zod";
import type { DocumentTarget, DocumentWriter } from "./application/ports/document-writer.js";
import type { WriteProjectDocumentUseCase } from "./application/use-cases/write-project-document.js";
import { CommandError } from "./command.js";

export const documentRevision = z.string().regex(/^[0-9a-f]{64}$/);
export const expectedRevision = documentRevision.optional();

type WriteScope = {
  projectRoot: string;
  formattedContents?: string;
  confirm?: (message: string) => Promise<boolean>;
};

const outputSchema = z.strictObject({ path: z.string(), revision: documentRevision });

export const documentSnapshotSchema = outputSchema.extend({ contents: z.string() });

export async function readDocumentSnapshot(
  reader: Pick<DocumentWriter, "read">,
  projectRoot: string,
  path: string,
  preserveBom = false,
) {
  const snapshot = await reader.read(projectRoot, path, preserveBom);
  if (!snapshot) throw new CommandError("not-found", `No document exists at ${path}.`);
  return documentSnapshotSchema.parse({ path, ...snapshot });
}

export function documentWriteCommand<
  Name extends string,
  Input extends { expectedRevision?: string },
>(
  name: Name,
  description: string,
  inputSchema: z.ZodType<Input>,
  selectDocument: (input: Input) => DocumentTarget & { data: unknown },
  writeDocument: WriteProjectDocumentUseCase,
) {
  function prepareWrite(raw: unknown, scope: WriteScope) {
    const input = inputSchema.safeParse(raw);
    if (!input.success) {
      const field = input.error.issues[0]?.path.join(".");
      const name = field?.match(/^[a-zA-Z0-9.$-]+$/) ? ` (${field.slice(0, 100)})` : "";
      throw new CommandError("invalid-input", `Invalid document write input${name}.`);
    }
    return {
      ...scope,
      ...selectDocument(input.data),
      expectedRevision: input.data.expectedRevision,
    };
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
      const { path, currentRevision } = await writeDocument.prepare(prepareWrite(raw, scope));
      return { path, currentRevision };
    },
    async run(raw: unknown, scope: WriteScope) {
      return outputSchema.parse(await writeDocument.execute(prepareWrite(raw, scope)));
    },
  };
}
