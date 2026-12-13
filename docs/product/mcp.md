# Connect an MCP client

The local MCP server reads one motion-design-studio project over stdio. It exposes `script` and
`costs` by default. Use the CLI to read theme documents. Rendering stays unavailable until project
code runs with network egress blocked (MDS-53). Project creation, spending grants and settlement
stay in the CLI.

When `script` is called with `withRevision`, the result contains validated JSON and the
revision of the source file on disk.

Start the server with `motion-design-studio mcp` in the directory containing `motion.json`, or pass
`--project /absolute/path/to/project` in your client's launch configuration. Use the absolute path
to the installed CLI in the examples. For a local checkout, use the absolute path to Node as the
command and insert the absolute path to `dist/main.mjs` before `mcp` in the arguments.

## Claude Code

Register the server from the project directory and run `/mcp` in Claude Code to check the connection.
[Claude Code MCP docs](https://code.claude.com/docs/en/mcp#option-3-add-a-local-stdio-server).

```sh
claude mcp add --scope local --transport stdio motion-design-studio -- \
  /absolute/path/to/motion-design-studio mcp --project /absolute/path/to/project
```

## Codex

Add this entry to `~/.codex/config.toml`, then check it with `codex mcp list`.
[Codex MCP docs](https://developers.openai.com/codex/mcp/).

```toml
[mcp_servers.motion_design_studio]
command = "/absolute/path/to/motion-design-studio"
args = ["mcp", "--project", "/absolute/path/to/project"]
```

## Claude Desktop and Cursor

In Claude Desktop, open **Settings**, then **Developer**, then **Edit Config**. Add the entry to
`claude_desktop_config.json` and restart the app. In Cursor, add the same entry to
`~/.cursor/mcp.json` and check the server in Cursor's MCP settings.
[Claude Desktop setup](https://modelcontextprotocol.io/docs/develop/connect-local-servers).
[Cursor MCP setup](https://cursor.com/guides/coding-agent-mcp).

```json
{
  "mcpServers": {
    "motion-design-studio": {
      "command": "/absolute/path/to/motion-design-studio",
      "args": ["mcp", "--project", "/absolute/path/to/project"]
    }
  }
}
```

## Limit tool access

To expose only `script`, save `["script"]` in a JSON file outside the project. Add
`--allowlist /absolute/path/to/allowlist.json` to the launch arguments and restart the server.
The list can narrow the available tools. An empty list disables all tools. The server
refuses to start if a supplied allowlist is invalid or names an unavailable command.

Keep provider credentials out of the client's MCP configuration. The read tools use project
data and require no provider credentials. Keep secrets out of authored script text, which
the server reads as project data. The server sends invocation outcomes to stderr for the
client's logs. Stdout carries MCP messages. A message over 1 MiB produces a stderr diagnostic
and a non-zero exit status when the client closes stdin. Other messages still receive responses.
