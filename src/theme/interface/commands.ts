import { z } from "zod";
import type { DocumentWriter } from "../../catalog/application/ports/document-writer.js";
import type { WriteProjectDocumentUseCase } from "../../catalog/application/use-cases/write-project-document.js";
import { CommandError } from "../../catalog/command.js";
import {
  documentSnapshotSchema,
  documentWriteCommand,
  expectedRevision,
  readDocumentSnapshot,
} from "../../catalog/document-write.js";
import { themeSoundsSchema, themeTokensSchema } from "../application/theme.js";

const inputSchema = z.discriminatedUnion("document", [
  z.strictObject({ document: z.literal("tokens"), data: themeTokensSchema, expectedRevision }),
  z.strictObject({ document: z.literal("sounds"), data: themeSoundsSchema, expectedRevision }),
]);

export function themeWriteCommand(writeDocument: WriteProjectDocumentUseCase) {
  return documentWriteCommand(
    "theme-write",
    "Write one validated theme document",
    inputSchema,
    ({ document, data }) => ({ path: `theme/${document}.json`, data }),
    writeDocument,
  );
}

const readInputSchema = z.strictObject({ document: z.enum(["tokens", "sounds"]) });

export function themeCommand(reader: Pick<DocumentWriter, "read">) {
  return {
    name: "theme" as const,
    description: "Read a theme document and its revision",
    inputSchema: readInputSchema,
    outputSchema: documentSnapshotSchema,
    effects: ["read"] as const,
    cli: {
      positional: "document",
      usage: "theme <tokens|sounds> [--json]",
      flags: {},
      json: true,
    },
    async run(raw: unknown, { projectRoot }: { projectRoot: string }) {
      const input = readInputSchema.safeParse(raw);
      if (!input.success)
        throw new CommandError("invalid-input", "Provide a theme document: tokens or sounds.");
      return readDocumentSnapshot(reader, projectRoot, `theme/${input.data.document}.json`);
    },
  };
}
