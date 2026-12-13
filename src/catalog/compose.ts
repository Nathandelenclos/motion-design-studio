import process from "node:process";
import { CreateProjectUseCase, initCommand } from "../project/index.js";
import { NodeDependencyInstaller } from "../project/infrastructure/node-dependency-installer.js";
import { NodeProjectDirectory } from "../project/infrastructure/node-project-directory.js";

import { CheckScriptUseCase, scriptCommand } from "../script/index.js";
import { NodeScriptReader } from "../script/infrastructure/node-script-reader.js";

export const commands = {
  script: scriptCommand(new CheckScriptUseCase(new NodeScriptReader())),
  init: initCommand(
    new CreateProjectUseCase(
      new NodeProjectDirectory(),
      new NodeDependencyInstaller(process.env.npm_config_user_agent),
    ),
  ),
};
