import process from "node:process";
import { parseArgs } from "node:util";
import { CommandError } from "../catalog/command.js";
import { commands } from "../catalog/compose.js";
import { runHelp } from "./help.js";

type Output = Pick<Console, "log" | "error">;

type HandlerInput = {
  input: Record<string, string | undefined>;
  target: string | undefined;
  extra: string[];
  options: string[];
  values: { force?: string | boolean; install?: string | boolean };
  projectRoot: string;
  json: boolean;
};

const handlers = {
  script: {
    invalidInputExitCode: 2,
    invalidArgumentsMessage: "Invalid script command arguments. See script --help.",
    async run({ input, extra, options, projectRoot, json }: HandlerInput) {
      if (extra.length > 0 || new Set(options).size !== options.length) {
        throw new CommandError(
          "invalid-input",
          "Provide one video slug and at most one --json flag.",
        );
      }
      const result = await commands.script.run(input, { projectRoot });
      return json ? JSON.stringify(result) : commands.script.summarize(result);
    },
  },
  init: {
    invalidInputExitCode: 1,
    invalidArgumentsMessage: "Invalid init command arguments. See init --help.",
    async run({ input, target, extra, values }: HandlerInput) {
      if (extra.length > 0) {
        throw new CommandError("invalid-input", "Provide exactly one project directory.");
      }
      try {
        await commands.init.run({
          ...input,
          force: values.force,
          install: values.install,
        });
      } catch (error) {
        if (error instanceof Error) {
          throw new CommandError("internal", error.message);
        }
        throw error;
      }
      return `Created project in ${JSON.stringify(target)}`;
    },
  },
} satisfies Record<
  keyof typeof commands,
  {
    invalidInputExitCode: number;
    invalidArgumentsMessage: string;
    run(input: HandlerInput): Promise<string>;
  }
>;

function parseCommandArgs(
  args: string[],
  cli: (typeof commands)[keyof typeof commands]["cli"],
  invalidArgumentsMessage: string,
) {
  try {
    return parseArgs({
      args,
      options: {
        ...cli.flags,
        help: { type: "boolean", short: "h" },
        ...(cli.json && { json: { type: "boolean" } }),
      },
      allowPositionals: true,
      allowNegative: true,
      tokens: true,
    });
  } catch (error) {
    const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
    if (
      code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ||
      code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE"
    ) {
      throw new CommandError("invalid-input", invalidArgumentsMessage);
    }
    throw error;
  }
}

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

  const handler = handlers[command.name];
  let json = command.cli.json && commandArgs.includes("--json");
  try {
    const { values, positionals, tokens } = parseCommandArgs(
      commandArgs,
      command.cli,
      handler.invalidArgumentsMessage,
    );
    json = values.json === true;
    if (values.help) {
      output.log(`Usage: motion-design-studio ${command.cli.usage}`);
      return 0;
    }
    const [target, ...extra] = positionals;
    const message = await handler.run({
      input: { [command.cli.positional]: target },
      target,
      extra,
      options: tokens.filter((token) => token.kind === "option").map(({ name }) => name),
      values,
      projectRoot,
      json,
    });
    output.log(message);
    return 0;
  } catch (error) {
    const { code, message } =
      error instanceof CommandError
        ? error
        : new CommandError("internal", `Could not run the ${command.name} command.`);
    output.error(json ? JSON.stringify({ code, message }) : message);
    return code === "invalid-input" ? handler.invalidInputExitCode : 1;
  }
}
