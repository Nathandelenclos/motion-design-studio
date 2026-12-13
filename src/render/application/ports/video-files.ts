export type VideoFile = Readonly<{
  slug: string;
  contents: string | null;
}>;

export interface VideoFiles {
  list(projectDirectory: string): Promise<readonly VideoFile[] | null>;
}
