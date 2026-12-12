import process from "node:process";
import { CreateProjectUseCase, initCommand } from "../project/index.js";
import { NodeDependencyInstaller } from "../project/infrastructure/node-dependency-installer.js";
import { NodeProjectDirectory } from "../project/infrastructure/node-project-directory.js";

import { CheckScriptUseCase, scriptCommand } from "../script/index.js";
import { NodeScriptReader } from "../script/infrastructure/node-script-reader.js";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	createSpending,
	type PaidOutputLookup,
	spendingCommands,
} from "../spending/index.js";
import { FileSpending } from "../spending/infrastructure/file-spending.js";

export function composeSpending(
	project: string,
	configuration = join(homedir(), ".motion-design-studio"),
	hasCompletedOutput: PaidOutputLookup = async () => false,
) {
	const store = new FileSpending(project, configuration);
	const spending = createSpending(store, store, hasCompletedOutput);
	return { spending, commands: spendingCommands(spending) };
}

export {
	type Confirm,
	SpendingError,
	spendingHelp,
} from "../spending/index.js";

export const commands = {
  script: scriptCommand(new CheckScriptUseCase(new NodeScriptReader())),
  init: initCommand(
    new CreateProjectUseCase(
      new NodeProjectDirectory(),
      new NodeDependencyInstaller(process.env.npm_config_user_agent),
    ),
  ),
};
