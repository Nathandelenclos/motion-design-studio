import { providerKeyEnvironment } from "../../shared/index.js";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { z } from "zod";
import type { AgentLaunch } from "../application/agent-session.js";
import { connectAcp, type McpServer } from "./acp-agent.js";
import { secretRedaction } from "./redaction.js";

const adapters = {
  "claude-code": {
    name: "Claude Code",
    executable: "claude-agent-acp",
    credentials: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"],
  },
  codex: {
    name: "Codex",
    executable: "codex-acp",
    credentials: [providerKeyEnvironment.openai, "CODEX_API_KEY"],
  },
} as const;

const settings = z.strictObject({
  adapter: z.enum(["claude-code", "codex"]),
  executable: z.string().min(1).max(4096),
  credentials: z.array(z.string().max(64)).max(3).default([]),
  mcpAllowlist: z.string().min(1).max(4096).optional(),
});

function outside(project: string, path: string) {
  const part = relative(project, path);
  return part === ".." || part.startsWith(`..${sep}`) || isAbsolute(part);
}

async function trustedPath(project: string, path: string) {
  if (!isAbsolute(path) || !outside(project, resolve(path))) throw new Error("Untrusted path.");
  const canonical = await realpath(path);
  if (!outside(project, canonical)) throw new Error("Untrusted path.");
  const projectInfo = await stat(project);
  for (let entry = canonical;; entry = dirname(entry)) {
    const info = await stat(entry);
    if (info.dev === projectInfo.dev && info.ino === projectInfo.ino) throw new Error("Untrusted path.");
    const sticky = info.isDirectory() && info.uid === 0 && (info.mode & 0o1000) !== 0;
    if ((info.uid !== 0 && info.uid !== process.getuid?.()) || (!sticky && (info.mode & 0o022) !== 0))
      throw new Error("Untrusted ownership or file permissions.");
    if (dirname(entry) === entry) break;
  }
  return canonical;
}

async function readSettings(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Invalid agent settings file.");
    const buffer = Buffer.alloc(8193);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > 8192) throw new Error("Agent settings exceed 8 KiB.");
    return settings.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset))));
  } finally {
    await file.close();
  }
}

export function agentDigest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export type AgentConfiguration<Tool extends string = string> = {
  configuration: string;
  project: string;
  tools: readonly Tool[];
  readAllowlist(path: string): Promise<string[]>;
};

async function resolveAgentSettings(options: AgentConfiguration) {
  const { project } = options;
  const path = await trustedPath(project, join(options.configuration, "agent.json"))
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
  if (!path) return undefined;
  const config = await readSettings(path);
  const adapter = adapters[config.adapter];
  if (basename(config.executable) !== adapter.executable) throw new Error("Unexpected adapter executable.");
  const executable = await trustedPath(project, config.executable);
  const binary = await stat(executable, { bigint: true });
  if (!binary.isFile()) throw new Error("Expected an adapter file.");
  await access(executable, constants.X_OK);
  const allowed = config.mcpAllowlist === undefined ? options.tools :
    await options.readAllowlist(config.mcpAllowlist);
  if (allowed.some((tool) => !options.tools.includes(tool))) throw new Error("Unsupported agent MCP command.");
  const supported: readonly string[] = adapter.credentials;
  if (config.credentials.some((name) => !supported.includes(name))) throw new Error("Unsupported agent credential.");
  return { path, config, adapter, executable, binary, allowed };
}

export async function readAgentSettings<Tool extends string>(options: AgentConfiguration<Tool>) {
  try {
    const resolved = await resolveAgentSettings(options);
    if (!resolved) return { status: "missing" } as const;
    const { config, adapter, allowed } = resolved;
    return {
      status: "configured" as const,
      adapter: config.adapter,
      executable: adapter.executable,
      forwardedVariables: adapter.credentials.filter((name) => config.credentials.includes(name)),
      mcpCommands: options.tools.filter((name) => allowed.includes(name)),
    };
  } catch {
    return { status: "invalid" } as const;
  }
}

export async function configuredAgent(options: AgentConfiguration & {
  secrets: string[];
  mcp(allowed: readonly string[]): McpServer;
}): Promise<AgentLaunch> {
  const { project } = options;
  if (process.platform !== "darwin" && process.platform !== "linux") {
    throw new Error("Agent process groups are unavailable on this platform.");
  }
  const projectIdentity = await stat(project, { bigint: true });
  const resolved = await resolveAgentSettings(options);
  if (!resolved) throw new Error("Agent settings are missing.");
  const { path, config, adapter, executable, binary, allowed } = resolved;
  const node = await trustedPath(project, process.execPath);
  const env: NodeJS.ProcessEnv = {
    PATH: [dirname(node), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter),
  };
  for (const [name, value] of Object.entries(process.env)) {
    if (name === "HOME" || name === "LANG" || name === "LC_ALL" || /^LC_[A-Z_]+$/.test(name) ||
      config.credentials.includes(name)) env[name] = value;
  }
  const redaction = secretRedaction([
    ...options.secrets,
    ...Object.entries(process.env)
      .filter(([name]) => /(?:^|_)(?:API_KEY|AUTH_TOKEN|OAUTH_TOKEN|SECRET|PASSWORD|TOKEN|PRIVATE_KEY)$/.test(name))
      .map(([, value]) => value),
  ]);
  return {
    name: adapter.name,
    revision: agentDigest([
      projectIdentity.dev.toString(), projectIdentity.ino.toString(),
      path, config, executable, binary.dev.toString(), binary.ino.toString(), binary.ctimeNs.toString(),
      env, allowed,
    ]),
    redact: redaction.redact,
    display: redaction.display,
    async connect(callbacks, signal) {
      const mcp = options.mcp(allowed);
      signal.throwIfAborted();
      return connectAcp({ executable, project, env, mcp: [mcp], redaction, callbacks });
    },
  };
}
