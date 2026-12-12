import process from "node:process";
import { CreateProjectUseCase, initCommand } from "../project/index.js";
import { NodeDependencyInstaller } from "../project/infrastructure/node-dependency-installer.js";
import { NodeProjectDirectory } from "../project/infrastructure/node-project-directory.js";

export const commands = {
  init: initCommand(
    new CreateProjectUseCase(
      new NodeProjectDirectory(),
      new NodeDependencyInstaller(process.env.npm_config_user_agent),
    ),
  ),
};
