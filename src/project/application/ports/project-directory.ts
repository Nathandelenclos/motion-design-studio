import type { RemotionSkillsSource } from "./remotion-skills-source.js";

type ProjectFile<Content> = Readonly<{ path: string; content: Content }>;

export interface ProjectContents {
  readonly directories: readonly string[];
  readonly files: Readonly<Record<string, string>>;
  readonly loadRemotionSkills?: RemotionSkillsSource["load"];
  readonly exampleMusic: Readonly<{
    library: ProjectFile<string>;
    audio: ProjectFile<Uint8Array>;
    video: ProjectFile<string>;
  }>;
}

export type ProjectWriteResult = Readonly<{
  preservedMusicLibrary?: string;
  preservedSkills?: readonly string[];
  skippedClaudeSkills?: boolean;
  remotionSkillsUnavailable?: boolean;
}>;

export interface ProjectDirectory {
  write(path: string, contents: ProjectContents, overwrite: boolean): Promise<ProjectWriteResult>;
}
