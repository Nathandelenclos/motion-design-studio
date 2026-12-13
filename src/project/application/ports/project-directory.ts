export interface ProjectContents {
  readonly directories: readonly string[];
  readonly files: Readonly<Record<string, string>>;
}

export interface ProjectDirectory {
  write(path: string, contents: ProjectContents, overwrite: boolean): Promise<void>;
}
