export const studioLaunchCommand = {
  name: "studio",
  description: "Open the local Studio",
  cli: { usage: "studio" },
} as const;

export const mcpLaunchCommand = {
  name: "mcp",
  description: "Start a project MCP server over stdio",
  cli: { usage: "mcp [--project <dir>] [--allowlist <file>]" },
} as const;

export const launcherCommands = [studioLaunchCommand, mcpLaunchCommand] as const;
