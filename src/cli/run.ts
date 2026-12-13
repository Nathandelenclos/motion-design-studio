import process from "node:process";
import { createInterface } from "node:readline/promises";
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { CommandError } from "../catalog/command.js";
import { type Confirm, commands, SpendingError } from "../catalog/compose.js";
import { runHelp } from "./help.js";
import { formatCosts } from "./spending.js";

type Output = Pick<Console, "log" | "error">;

type Invocation = Readonly<{
  project?: string;
  configuration?: string;
  terminal?: Readonly<{
    stdinIsTTY?: boolean;
    stdoutIsTTY?: boolean;
    confirm: Confirm;
  }>;
}>;

type HandlerInput = {
  input: Record<string, string | undefined>;
  target: string | undefined;
  extra: string[];
  options: string[];
  values: { force: boolean; install: boolean; revoke: boolean };
  invocation: Invocation;
  json: boolean;
};

async function prompt(message: string): Promise<boolean> {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return (
      (await terminal.question(`${message} [y/N] `)).trim().toLowerCase() ===
      "y"
    );
  } finally {
    terminal.close();
  }
}

function spendingScope(invocation: Invocation) {
  const terminal = invocation.terminal ?? {
    stdinIsTTY: process.stdin.isTTY,
    stdoutIsTTY: process.stdout.isTTY,
    confirm: prompt,
  };
  return {
    project: invocation.project ?? process.cwd(),
    configuration: invocation.configuration,
    confirm:
      terminal.stdinIsTTY && terminal.stdoutIsTTY
        ? terminal.confirm
        : undefined,
  };
}

const invalidSpendingArguments = (name: string) =>
  `Invalid arguments. Run motion-design-studio ${name} --help.`;

const handlers = {
  script: {
    invalidInputExitCode: 2,
    invalidArgumentsMessage:
      "Invalid script command arguments. See script --help.",
    async run({ input, extra, options, invocation, json }: HandlerInput) {
      if (extra.length > 0 || new Set(options).size !== options.length) {
        throw new CommandError(
          "invalid-input",
          "Provide one video slug and at most one --json flag.",
        );
      }
      const result = await commands.script.run(input, {
        projectRoot: invocation.project ?? process.cwd(),
      });
      return json ? JSON.stringify(result) : commands.script.summarize(result);
    },
  },
  init: {
    invalidInputExitCode: 1,
    invalidArgumentsMessage: "Invalid init command arguments. See init --help.",
    async run({ input, target, extra, values }: HandlerInput) {
      if (extra.length > 0) {
        throw new CommandError(
          "invalid-input",
          "Provide exactly one project directory.",
        );
      }
      try {
        const { preservedMusicLibrary } = await commands.init.run({
          ...input,
          force: values.force,
          install: values.install,
        });
        const created = `Created project in ${JSON.stringify(target)}`;
        return preservedMusicLibrary ? `${created}\nKept ${preservedMusicLibrary}.` : created;
      } catch (error) {
        if (error instanceof Error) {
          throw new CommandError("internal", error.message);
        }
        throw error;
      }
    },
  },
  costs: {
    invalidInputExitCode: 1,
    invalidArgumentsMessage: invalidSpendingArguments("costs"),
    async run({ target, invocation }: HandlerInput) {
      if (target !== undefined)
        throw new SpendingError("invalid-input", this.invalidArgumentsMessage);
      return formatCosts(
        await commands.costs.run({}, spendingScope(invocation)),
      );
    },
  },
  "costs-settle": {
    invalidInputExitCode: 1,
    invalidArgumentsMessage: invalidSpendingArguments("costs-settle"),
    async run({ input, extra, invocation }: HandlerInput) {
      if (extra.length > 0)
        throw new SpendingError("invalid-input", this.invalidArgumentsMessage);
      await commands["costs-settle"].run(input, spendingScope(invocation));
      return "Call settled.";
    },
  },
  "spending-grant": {
    invalidInputExitCode: 1,
    invalidArgumentsMessage: invalidSpendingArguments("spending-grant"),
    async run({ target, extra, values, invocation }: HandlerInput) {
      if (extra.length > 0 || (values.revoke && target !== undefined)) {
        throw new SpendingError("invalid-input", this.invalidArgumentsMessage);
      }
      const amount =
        target !== undefined && /^[0-9]+$/.test(target)
          ? Number(target)
          : undefined;
      const { revoked } = await commands["spending-grant"].run(
        { usdMicros: values.revoke ? 0 : amount },
        spendingScope(invocation),
      );
      return revoked ? "Spending grant revoked." : "Spending grant saved.";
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
  allowNegative: boolean,
) {
  try {
    const options: ParseArgsOptionsConfig = {
      ...cli.flags,
      help: { type: "boolean", short: "h" },
      ...(cli.json && { json: { type: "boolean" } }),
    };
    return parseArgs({
      args,
      options,
      allowPositionals: true,
      allowNegative,
      tokens: true,
    });
  } catch (error) {
    const code =
      error instanceof Error
        ? (error as NodeJS.ErrnoException).code
        : undefined;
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
  invocation: Invocation | string = {},
): Promise<number> {
  const scope =
    typeof invocation === "string" ? { project: invocation } : invocation;
  const [name, ...commandArgs] = args;
  const catalog = Object.values(commands);
  const command = catalog.find((entry) => entry.name === name);
  if (!command) {
    return runHelp(
      args,
      output,
      catalog
        .map((entry) => `  ${entry.name}  ${entry.description}`)
        .join("\n"),
    );
  }

  const handler = handlers[command.name];
  let json = command.cli.json && commandArgs.includes("--json");
  try {
    const { values, positionals, tokens } = parseCommandArgs(
      commandArgs,
      command.cli,
      handler.invalidArgumentsMessage,
      command.name === "init" || command.name === "script",
    );
    json = values.json === true;
    if (values.help) {
      output.log(`Usage: motion-design-studio ${command.cli.usage}`);
      return 0;
    }
    const [target, ...extra] = positionals;
    const message = await handler.run({
      input:
        "positional" in command.cli ? { [command.cli.positional]: target } : {},
      target,
      extra,
      options: tokens
        .filter((token) => token.kind === "option")
        .map(({ name }) => name),
      values: {
        force: values.force === true,
        install: values.install !== false,
        revoke: values.revoke === true,
      },
      invocation: scope,
      json,
    });
    output.log(message);
    return 0;
  } catch (error) {
    const { code, message } =
      error instanceof CommandError || error instanceof SpendingError
        ? error
        : new CommandError(
            "internal",
            `Could not run the ${command.name} command.`,
          );
    output.error(json ? JSON.stringify({ code, message }) : message);
    return code === "invalid-input" ? handler.invalidInputExitCode : 1;
  }
}
