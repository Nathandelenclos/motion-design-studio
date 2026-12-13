import process from "node:process";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { mcpLaunchCommand } from "../catalog/launcher-commands.js";
import { createMcpServer, studioAgentReads } from "./server.js";

const usage = `Usage: motion-design-studio ${mcpLaunchCommand.cli.usage}`;
const maxMessageBytes = 1024 * 1024;

async function* boundedMessages(
  input: AsyncIterable<Buffer>,
  reportOversized: () => void,
): AsyncGenerator<Buffer> {
  let parts: Buffer[] = [];
  let length = 0;
  let oversized = false;
  for await (const chunk of input) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline === -1 ? chunk.length : newline + 1;
      if (!oversized) {
        length += end - start;
        if (length > maxMessageBytes) {
          reportOversized();
          oversized = true;
          parts = [];
        } else {
          parts.push(chunk.subarray(start, end));
        }
      }
      if (newline !== -1) {
        if (!oversized) yield parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
        parts = [];
        length = 0;
        oversized = false;
      }
      start = end;
    }
  }
}

export async function runMcp(
  args: string[],
  output: Pick<Console, "log" | "error">,
  directory: string,
): Promise<number> {
  let project: string;
  let allowlistFile: string | undefined;
  let agentReads: (typeof studioAgentReads)[number][] | undefined;
  try {
    const { values, tokens } = parseArgs({
      args,
      options: {
        project: { type: "string" },
        allowlist: { type: "string" },
        "studio-agent-reads": { type: "string" },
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
    const requested = values["studio-agent-reads"];
    if (requested !== undefined) {
      if (allowlistFile !== undefined) throw new Error("Conflicting allowlists.");
      const reads = requested === "" ? [] : requested.split(",");
      agentReads = studioAgentReads.filter((name) => reads.includes(name));
      if (reads.length !== agentReads.length) throw new Error("Invalid Studio agent allowlist.");
    }
  } catch {
    output.error(usage);
    return 2;
  }

  try {
    const server = await createMcpServer({
      project,
      allowlistFile,
      studioAgentReads: agentReads,
      audit: (event) => output.error(JSON.stringify(event)),
    });
    let failed = false;
    const reportError = (message: string) => {
      failed = true;
      output.error(message);
    };
    const input = Readable.from(
      boundedMessages(process.stdin, () => reportError("MCP message exceeds 1 MiB.")),
      { objectMode: false },
    );
    server.onerror = () => reportError("MCP protocol error.");
    await server.connect(new StdioServerTransport(input, process.stdout));
    await finished(input, { cleanup: true });
    return failed ? 1 : 0;
  } catch (error) {
    output.error(error instanceof Error ? error.message : "Could not start the MCP server.");
    return 1;
  }
}
