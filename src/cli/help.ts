import { parseArgs } from "node:util";
import { spendingHelp } from "./spending.js";

const usage = `Usage: motion-design-studio [--help]\n\n  -h, --help  Show help\n\n${spendingHelp}`;

export function runHelp(
  args: string[],
  output: Pick<Console, "log" | "error">,
  commands?: string,
): number {
  let showHelp: boolean;
  try {
    const { values } = parseArgs({
      args,
      options: { help: { type: "boolean", short: "h" } },
    });
    showHelp = args.length === 0 || values.help === true;
  } catch {
    showHelp = false;
  }

  if (showHelp) {
    output.log(commands ? `${usage}\n\nCommands:\n${commands}` : usage);
    return 0;
  }

  output.error("Unsupported arguments. Run motion-design-studio --help.");
  return 1;
}
