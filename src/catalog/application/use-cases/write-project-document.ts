import { CommandError } from "../../command.js";
import {
  type DocumentTarget,
  type DocumentWriter,
  maxDocumentBytes,
} from "../ports/document-writer.js";

type WriteDocument = DocumentTarget & {
  projectRoot: string;
  data: unknown;
  formattedContents?: string;
  expectedRevision?: string | null;
  confirm?: (message: string) => Promise<boolean>;
};

export function revisionConflict(path: string, currentRevision: string | null) {
  return new CommandError("conflict", `${path} changed. Read it again before writing.`, {
    currentRevision,
  });
}

export class WriteProjectDocumentUseCase {
  constructor(private readonly writer: DocumentWriter) {}

  async prepare({ projectRoot, path, data, formattedContents }: WriteDocument) {
    const contents = formattedContents ?? `${JSON.stringify(data, null, 2)}\n`;
    if (new TextEncoder().encode(contents).length > maxDocumentBytes) {
      throw new CommandError("invalid-input", "The document must be at most 1 MiB.");
    }
    const currentRevision = await this.writer.revision(projectRoot, path);
    return { path, contents, currentRevision };
  }

  async execute(input: WriteDocument) {
    const { path, contents, currentRevision } = await this.prepare(input);
    const { projectRoot, confirm, expectedRevision, createParent } = input;
    if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
      throw revisionConflict(path, currentRevision);
    }
    if (currentRevision !== null) {
      const accepted = confirm
        ? await confirm(`Replace ${path} at revision ${currentRevision}?`)
        : expectedRevision !== undefined;
      if (!accepted) {
        throw new CommandError("confirmation-required", `Replacement of ${path} needs approval.`, {
          currentRevision,
        });
      }
    }
    const revision = await this.writer.replace(
      projectRoot,
      { path, createParent },
      currentRevision,
      contents,
    );
    return { path, revision };
  }
}
