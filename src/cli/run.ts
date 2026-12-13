import { parseArgs } from "node:util";
import { commands } from "../catalog/compose.js";
import { runHelp } from "./help.js";

type Output = Pick<Console, "log" | "error">;

export async function runCli(args: string[], output: Output): Promise<number> {
  const [name, ...commandArgs] = args;
  const command = commands.init;
  if (name !== command.name) {
    return runHelp(args, output, `  ${command.name}  ${command.description}`);
  }

  try {
    const { values, positionals } = parseArgs({
      args: commandArgs,
      options: { ...command.cli.flags, help: { type: "boolean", short: "h" } },
      allowPositionals: true,
      allowNegative: true,
    });
    if (values.help) {
      output.log(`Usage: motion-design-studio ${command.cli.usage}`);
      return 0;
    }
    const [directory, ...extra] = positionals;
    if (extra.length > 0) {
      throw new Error("Provide exactly one project directory.");
    }
    await command.run({
      directory,
      force: values.force,
      install: values.install,
    });
    output.log(`Created project in ${JSON.stringify(directory)}`);
    return 0;
  } catch (error) {
    output.error(error instanceof Error ? error.message : "Could not create the project.");
    return 1;
  }
}
