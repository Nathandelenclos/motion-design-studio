import { z } from "zod";
import {
  type DocumentWriter,
  documentWriteCommand,
  expectedRevision,
} from "../../catalog/document-write.js";
import { themeSoundsSchema, themeTokensSchema } from "../application/theme.js";

const inputSchema = z.discriminatedUnion("document", [
  z.strictObject({ document: z.literal("tokens"), data: themeTokensSchema, expectedRevision }),
  z.strictObject({ document: z.literal("sounds"), data: themeSoundsSchema, expectedRevision }),
]);

export function themeWriteCommand(writer: DocumentWriter) {
  return documentWriteCommand(
    "theme-write",
    "Write one validated theme document",
    inputSchema,
    ({ document, data }) => ({ path: `theme/${document}.json`, data }),
    writer,
  );
}
