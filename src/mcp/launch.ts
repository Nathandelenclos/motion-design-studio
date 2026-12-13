import process from "node:process";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.js";

const usage = "Usage: motion-design-studio mcp [--project <dir>] [--allowlist <file>]";

export async function runMcp(
  args: string[],
  output: Pick<Console, "log" | "error">,
  directory: string,
): Promise<number> {
  let project: string;
  let allowlistFile: string | undefined;
  try {
    const { values, tokens } = parseArgs({
      args,
      options: {
        project: { type: "string" },
        allowlist: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      tokens: true,
    });
    const options = tokens.filter((token) => token.kind === "option");
    if (new Set(options.map(({ name }) => name)).size !== options.length) {
      throw new Error("Duplicate options.");
    }
    if (values.help) {
      output.log(usage);
      return 0;
    }
    project = values.project ?? directory;
    allowlistFile = values.allowlist;
  } catch {
    output.error(usage);
    return 2;
  }

  try {
    const server = await createMcpServer({
      project,
      allowlistFile,
      audit: (event) => output.error(JSON.stringify(event)),
    });
    await server.connect(
      new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 64 * 1024 }),
    );
    return 0;
  } catch (error) {
    output.error(error instanceof Error ? error.message : "Could not start the MCP server.");
    return 1;
  }
}
