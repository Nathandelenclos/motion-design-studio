export interface DependencyInstaller {
  install(directory: string): Promise<void>;
}
