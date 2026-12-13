import process from "node:process";
import { parseArgs } from "node:util";
import { CommandError } from "../catalog/command.js";
import { commands } from "../catalog/compose.js";
import { runHelp } from "./help.js";

type Output = Pick<Console, "log" | "error">;

export async function runCli(
  args: string[],
  output: Output,
  projectRoot = process.cwd(),
): Promise<number> {
  const [name, ...commandArgs] = args;
  const catalog = Object.values(commands);
  const command = catalog.find((entry) => entry.name === name);
  if (!command) {
    return runHelp(
      args,
      output,
      catalog.map((entry) => `  ${entry.name}  ${entry.description}`).join("\n"),
    );
  }

  let json = command.cli.json && commandArgs.includes("--json");
  try {
    const { values, positionals, tokens } = parseArgs({
      args: commandArgs,
      options: {
        ...command.cli.flags,
        help: { type: "boolean", short: "h" },
        ...(command.cli.json && { json: { type: "boolean" } }),
      },
      allowPositionals: true,
      allowNegative: true,
      tokens: true,
    });
    json = values.json === true;
    if (values.help) {
      output.log(`Usage: motion-design-studio ${command.cli.usage}`);
      return 0;
    }
    const [target, ...extra] = positionals;
    const input = { [command.cli.positional]: target };
    if (command.name === "script") {
      const options = tokens.filter((token) => token.kind === "option");
      if (extra.length > 0 || new Set(options.map(({ name }) => name)).size !== options.length) {
        throw new CommandError(
          "invalid-input",
          "Provide one video slug and at most one --json flag.",
        );
      }
      const result = await command.run(input, { projectRoot });
      output.log(json ? JSON.stringify(result) : command.summarize(result));
    } else {
      if (extra.length > 0) {
        throw new Error("Provide exactly one project directory.");
      }
      await command.run({
        ...input,
        force: values.force,
        install: values.install,
      });
      output.log(`Created project in ${JSON.stringify(target)}`);
    }
    return 0;
  } catch (error) {
    if (command.name === "script") {
      const failure =
        error instanceof CommandError
          ? error
          : new CommandError(
              "invalid-input",
              "Invalid script command arguments. See script --help.",
            );
      const { code, message } = failure;
      output.error(json ? JSON.stringify({ code, message }) : message);
      return code === "invalid-input" ? 2 : 1;
    }
    output.error(error instanceof Error ? error.message : "Could not create the project.");
    return 1;
  }
}
