export type VideoFile = Readonly<{
  slug: string;
  contents: string | null;
}>;

export interface VideoFiles {
  list(projectDirectory: string, videoSlug?: string): Promise<readonly VideoFile[] | null>;
  readMusicLibrary(projectDirectory: string): Promise<string | null>;
  hasLocalAudioFile(projectDirectory: string, file: string): Promise<boolean>;
}
