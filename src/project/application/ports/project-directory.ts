export interface ProjectContents {
  readonly directories: readonly string[];
  readonly files: Readonly<Record<string, string>>;
  readonly binaryFiles?: Readonly<Record<string, Uint8Array>>;
}

export interface ProjectDirectory {
  write(path: string, contents: ProjectContents, overwrite: boolean): Promise<void>;
}
