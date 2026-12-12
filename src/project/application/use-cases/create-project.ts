import { basename, resolve } from "node:path";
import { createProjectManifest } from "../../domain/project-manifest.js";
import type { DependencyInstaller } from "../ports/dependency-installer.js";
import type { ProjectDirectory } from "../ports/project-directory.js";
import { projectTemplate } from "../project-template.js";

type CreateProjectInput = {
  directory: string;
  force: boolean;
  install: boolean;
};

export class CreateProjectUseCase {
  constructor(
    private readonly directory: ProjectDirectory,
    private readonly installer: DependencyInstaller,
  ) {}

  async execute(input: CreateProjectInput): Promise<void> {
    const directory = resolve(input.directory);
    const manifest = createProjectManifest(basename(directory));
    await this.directory.write(directory, projectTemplate(manifest), input.force);
    if (input.install) {
      await this.installer.install(directory);
    }
  }
}
