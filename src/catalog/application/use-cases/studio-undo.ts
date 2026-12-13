import { CommandError } from "../../command.js";
import type { DocumentWriter } from "../ports/document-writer.js";
import {
  type DocumentEdit,
  WriteProjectDocumentUseCase,
} from "./write-project-document.js";

type UndoEntry = DocumentEdit & { id: number };

export class StudioUndo {
  private readonly edits: UndoEntry[] = [];
  private nextId = 0;
  private pending = Promise.resolve();
  readonly writeDocument: WriteProjectDocumentUseCase;

  constructor(
    writer: DocumentWriter,
    private readonly projectRoot: string,
  ) {
    this.writeDocument = new WriteProjectDocumentUseCase(writer, (edit) => {
      this.edits.push({ ...edit, id: ++this.nextId });
      if (this.edits.length > 16) this.edits.shift();
    });
  }

  serialize<T>(operation: () => Promise<T>) {
    const result = this.pending.then(operation);
    this.pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async latest() {
    const edit = this.edits.at(-1);
    return edit ? { id: edit.id, path: edit.path } : null;
  }

  prepare(id: number) {
    return this.writeDocument.prepareRestore(this.target(id));
  }

  undo(
    id: number,
    confirm: (message: string) => Promise<boolean> = async () => false,
  ) {
    return this.serialize(async () => {
      const { previous, ...target } = this.target(id);
      const result = await this.writeDocument.restore({ ...target, confirm }, previous);
      this.edits.pop();
      return result;
    });
  }

  private target(id: number) {
    const edit = this.edits.at(-1);
    if (!edit || edit.id !== id) {
      throw new CommandError("conflict", "The last Studio edit changed. Open Undo again.");
    }
    return { ...edit, projectRoot: this.projectRoot };
  }
}
