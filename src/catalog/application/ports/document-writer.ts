export const maxDocumentBytes = 1024 * 1024;

export type DocumentTarget = Readonly<{ path: string; createParent?: boolean }>;
export type DocumentSnapshot = Readonly<{ contents: string; revision: string }>;

export interface DocumentWriter {
  read(projectRoot: string, path: string, preserveBom?: boolean): Promise<DocumentSnapshot | null>;
  revision(projectRoot: string, path: string): Promise<string | null>;
  replace(
    projectRoot: string,
    target: DocumentTarget,
    observedRevision: string | null,
    contents: string,
  ): Promise<string>;
  remove(projectRoot: string, target: DocumentTarget, observedRevision: string): Promise<void>;
}
