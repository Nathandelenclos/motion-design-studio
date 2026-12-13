export interface PreviewBundler {
  build(video: string, sceneIds: readonly string[], directory: string): Promise<void>;
}
