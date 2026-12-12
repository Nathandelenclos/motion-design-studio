import { parseArgs } from "node:util";

const usage = "Usage: motion-design-studio [--help]\n\n  -h, --help  Show help";

export function runHelp(args: string[], output: Pick<Console, "log" | "error">): number {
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
    output.log(usage);
    return 0;
  }

  output.error("Unsupported arguments. Run motion-design-studio --help.");
  return 1;
}
