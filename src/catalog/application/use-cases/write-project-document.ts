import { CommandError } from "../../command.js";
import {
  type DocumentSnapshot,
  type DocumentTarget,
  type DocumentWriter,
  maxDocumentBytes,
} from "../ports/document-writer.js";

type WriteScope = DocumentTarget & {
  projectRoot: string;
  expectedRevision?: string | null;
  confirm?: (message: string) => Promise<boolean>;
};

type WriteDocument = WriteScope & { data: unknown; formattedContents?: string };
type RestoreDocument = WriteScope & { expectedRevision: string; directoryIdentity: string };
export type DocumentEdit = {
  path: string;
  directoryIdentity: string;
  expectedRevision: string;
  previous: DocumentSnapshot | null;
};

export function revisionConflict(path: string, currentRevision: string | null) {
  return new CommandError("conflict", `${path} changed. Read it again before writing.`, {
    currentRevision,
  });
}

export class WriteProjectDocumentUseCase {
  constructor(
    private readonly writer: DocumentWriter,
    private readonly record?: (edit: DocumentEdit) => void,
  ) {}

  async prepare({ projectRoot, path, data, formattedContents }: WriteDocument) {
    const contents = formattedContents ?? `${JSON.stringify(data, null, 2)}\n`;
    if (new TextEncoder().encode(contents).length > maxDocumentBytes) {
      throw new CommandError("invalid-input", "The document must be at most 1 MiB.");
    }
    const currentRevision = await this.writer.revision(projectRoot, path);
    return { path, contents, currentRevision };
  }

  async execute(input: WriteDocument) {
    const directoryIdentity = this.record
      ? await this.writer.directoryIdentity(input.projectRoot, input.path)
      : undefined;
    const { path, contents, currentRevision } = await this.prepare(input);
    await this.confirm(input, currentRevision, "Replace");
    const previous = this.record ? await this.writer.read(input.projectRoot, path, true) : null;
    if (this.record && (previous?.revision ?? null) !== currentRevision) {
      throw revisionConflict(path, previous?.revision ?? null);
    }
    const revision = await this.writer.replace(input.projectRoot, { ...input, directoryIdentity }, currentRevision, contents);
    if (directoryIdentity && revision !== currentRevision) {
      this.record?.({ path, directoryIdentity, expectedRevision: revision, previous });
    }
    return { path, revision };
  }

  async prepareRestore({ projectRoot, path, expectedRevision, directoryIdentity }: RestoreDocument) {
    const currentRevision = await this.writer.revision(projectRoot, path, directoryIdentity);
    if (currentRevision !== expectedRevision) throw revisionConflict(path, currentRevision);
    return { path, currentRevision };
  }

  async restore(input: RestoreDocument, previous: DocumentSnapshot | null) {
    const { projectRoot, path, expectedRevision } = input;
    const { currentRevision } = await this.prepareRestore(input);
    await this.confirm(input, currentRevision, previous ? "Restore" : "Remove");
    if (previous) await this.writer.replace(projectRoot, input, expectedRevision, previous.contents);
    else await this.writer.remove(projectRoot, input, expectedRevision);
    return { path };
  }

  private async confirm(
    { path, confirm, expectedRevision }: WriteScope,
    currentRevision: string | null,
    action: "Replace" | "Restore" | "Remove",
  ) {
    if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
      throw revisionConflict(path, currentRevision);
    }
    if (currentRevision !== null) {
      const accepted = confirm
        ? await confirm(`${action} ${path} at revision ${currentRevision}?`)
        : expectedRevision !== undefined;
      if (!accepted) {
        throw new CommandError("confirmation-required", `Replacement of ${path} needs approval.`, {
          currentRevision,
        });
      }
    }
  }
}
