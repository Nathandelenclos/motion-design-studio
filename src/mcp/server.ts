import { randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import studioPackage from "../../package.json" with { type: "json" };
import { composeMcpCatalog } from "../catalog/compose.js";
import { readMcpAllowlist, resolveMcpProject, studioAgentReads } from "./project-scope.js";

export { studioAgentReads } from "./project-scope.js";

type AuditEvent = {
  time: string;
  entryPoint: "mcp";
  session: string;
  invocation: string;
  command?: string;
  outcome: string;
};

export async function createMcpServer(options: {
  project: string;
  allowlistFile?: string;
  studioAgentReads?: (typeof studioAgentReads)[number][];
  audit: (event: AuditEvent) => void;
}): Promise<Server> {
  const project = await resolveMcpProject(options.project);
  const allowed = options.studioAgentReads ?? (options.allowlistFile === undefined
    ? undefined
    : await readMcpAllowlist(project, options.allowlistFile));
  if (options.studioAgentReads?.some((tool) => !studioAgentReads.includes(tool))) {
    throw new Error("Unsupported Studio agent MCP command.");
  }
  const catalog = composeMcpCatalog(project, allowed);
  const session = randomUUID();
  const server = new Server(
    { name: studioPackage.name, version: studioPackage.version },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: catalog.tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
    const invocation = randomUUID();
    const { error, result } = await catalog.dispatch(params.name, params.arguments ?? {}, signal);
    options.audit({
      time: new Date().toISOString(),
      entryPoint: "mcp",
      session,
      invocation,
      command: error?.code === "unknown-command" ? undefined : params.name,
      outcome: error?.code ?? "succeeded",
    });
    const content = [{ type: "text" as const, text: JSON.stringify(error ?? result) }];
    return error ? { isError: true, content } : { structuredContent: result, content };
  });
  return server;
}
