import { createProjectManifest } from "../../domain/project-manifest.js";
import type { DependencyInstaller } from "../ports/dependency-installer.js";
import type { ProjectDirectory, ProjectWriteResult } from "../ports/project-directory.js";
import type { RemotionSkillsSource } from "../ports/remotion-skills-source.js";
import { projectTemplate } from "../project-template.js";

type CreateProjectInput = {
  directory: string;
  name: string;
  force: boolean;
  install: boolean;
};

type CreateProjectResult = ProjectWriteResult & { dependencyInstallError?: string };

export class CreateProjectUseCase {
  constructor(
    private readonly directory: ProjectDirectory,
    private readonly installer: DependencyInstaller,
    private readonly remotionSkills: RemotionSkillsSource,
  ) {}

  async execute({
    directory,
    name,
    force,
    install,
  }: CreateProjectInput): Promise<CreateProjectResult> {
    const manifest = createProjectManifest(name);
    const result = await this.directory.write(
      directory,
      {
        ...projectTemplate(manifest),
        loadRemotionSkills: () => this.remotionSkills.load(),
      },
      force,
    );
    if (install) {
      try {
        await this.installer.install(directory);
      } catch (error) {
        return {
          ...result,
          dependencyInstallError:
            error instanceof Error ? error.message : "Could not install project dependencies.",
        };
      }
    }
    return result;
  }
}
