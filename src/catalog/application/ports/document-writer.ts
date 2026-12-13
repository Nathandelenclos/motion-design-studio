export const maxDocumentBytes = 1024 * 1024;

export type DocumentTarget = Readonly<{
  path: string;
  createParent?: boolean;
  directoryIdentity?: string;
}>;
// The revision is the SHA-256 fingerprint of the original file bytes.
export type DocumentSnapshot = Readonly<{ contents: string; revision: string }>;

export interface DocumentWriter {
  read(projectRoot: string, path: string, preserveBom?: boolean): Promise<DocumentSnapshot | null>;
  directoryIdentity(projectRoot: string, path: string): Promise<string>;
  revision(projectRoot: string, path: string, directoryIdentity?: string): Promise<string | null>;
  replace(
    projectRoot: string,
    target: DocumentTarget,
    observedRevision: string | null,
    contents: string,
  ): Promise<string>;
  remove(projectRoot: string, target: DocumentTarget, observedRevision: string): Promise<void>;
}
