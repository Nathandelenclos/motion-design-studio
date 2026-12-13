import { spawn } from "node:child_process";
import process from "node:process";
import { z } from "zod";
import type { AgentConnection, AgentLaunch, FrameComment } from "../application/agent-session.js";
import type { secretRedaction } from "./redaction.js";

type Callbacks = Parameters<AgentLaunch["connect"]>[0];
export type McpServer = { name: string; command: string; args: string[]; env: { name: string; value: string }[] };
type Options = {
  executable: string;
  project: string;
  env: NodeJS.ProcessEnv;
  mcp: McpServer[];
  redaction: ReturnType<typeof secretRedaction>;
  callbacks: Callbacks;
};
const token = z.string().min(1).max(512);
const rpcId = z.union([z.int(), token]);
const envelope = z.object({
  jsonrpc: z.literal("2.0"),
  id: rpcId.optional(),
  method: token.optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});
const permission = z.object({
  sessionId: token,
  toolCall: z.object({
    title: z.string().min(1).max(4096),
    kind: z.string().max(64).optional(),
    locations: z.array(z.object({ path: z.string().max(4096) })).max(32).optional(),
    rawInput: z.unknown().optional(),
  }),
  options: z.array(z.object({
    optionId: token,
    kind: z.enum(["allow_once", "allow_always", "reject_once", "reject_always"]),
  })).max(32),
});
const update = z.object({
  sessionId: token,
  update: z.object({
    sessionUpdate: z.literal("agent_message_chunk"),
    content: z.object({ type: z.literal("text"), text: z.string() }),
  }),
});

export function connectAcp({
  executable, project, env, mcp, redaction, callbacks,
}: Options): AgentConnection {
  const child = spawn(executable, [], { cwd: project, env, shell: false, detached: true, stdio: "pipe" });
  const output = redaction.stream(callbacks.output);
  const pending = new Map<number, { resolve(value: unknown): void; reject(): void }>();
  let requestId = 0;
  let received = 0;
  let childrenExited = false;
  let stopping = false;
  let close: Promise<boolean> | undefined;
  let sessionId: string | undefined;
  let chunks: Buffer[] = [];

  const send = (message: object) => {
    if (!childrenExited && !child.stdin.destroyed) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    }
  };
  const terminate = (reason: string) => {
    if (stopping) return;
    stopping = true;
    callbacks.terminated(reason);
  };
  const deadline = setTimeout(() => terminate("Agent reached the 30-minute limit."), 30 * 60_000);

  const request = (method: string, params: object) => new Promise<unknown>((resolve, reject) => {
    if (childrenExited || stopping) return reject(new Error("Agent is unavailable."));
    const id = ++requestId;
    pending.set(id, { resolve, reject: () => reject(new Error("Agent request failed.")) });
    send({ id, method, params });
  });

  async function answerPermission(id: string | number, params: unknown) {
    const parsed = permission.safeParse(params);
    let selected: string | undefined;
    if (!stopping && sessionId && parsed.success && parsed.data.sessionId === sessionId) {
      const { toolCall, options } = parsed.data;
      const allow = options.find(({ kind }) => kind === "allow_once")?.optionId;
      const deny = options.find(({ kind }) => kind === "reject_once")?.optionId;
      const targets = toolCall.locations?.map(({ path }) => path).join("\n");
      const target = targets || JSON.stringify(toolCall.rawInput) || toolCall.title;
      const approved = await callbacks.permission({
        title: redaction.redact(toolCall.title),
        effect: redaction.redact(toolCall.kind ?? "Tool call"),
        target: redaction.redact(target).slice(0, 2048),
        canAllow: Boolean(allow),
      });
      if (!stopping) selected = approved ? allow : deny;
    }
    send({ id, result: { outcome: selected ? { outcome: "selected", optionId: selected } : { outcome: "cancelled" } } });
  }

  function receive(line: Buffer) {
    const packet = envelope.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)));
    if (packet.method === "session/request_permission" && packet.id !== undefined) {
      void answerPermission(packet.id, packet.params).catch(() => terminate("Invalid agent permission request."));
    } else if (packet.method === "session/update" && packet.id === undefined) {
      const message = update.safeParse(packet.params);
      if (sessionId && message.success && message.data.sessionId === sessionId) {
        output.write(message.data.update.content.text);
      }
    } else if (packet.method && packet.id !== undefined) {
      send({ id: packet.id, error: { code: -32601, message: "Client capability unavailable." } });
    } else if (!packet.method && typeof packet.id === "number") {
      const call = pending.get(packet.id);
      pending.delete(packet.id);
      if (packet.error !== undefined || !Object.hasOwn(packet, "result")) call?.reject();
      else call?.resolve(packet.result);
    }
  }

  function count(chunk: Buffer) {
    received += chunk.length;
    if (received > 1024 * 1024) terminate("Agent reached the 1 MiB output limit.");
    return !stopping;
  }

  child.stdout.on("data", (chunk: Buffer) => {
    if (!count(chunk)) return;
    try {
      let start = 0;
      for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
        chunks.push(chunk.subarray(start, end));
        receive(Buffer.concat(chunks));
        chunks = [];
        start = end + 1;
        if (stopping) return;
      }
      if (start < chunk.length) chunks.push(chunk.subarray(start));
    } catch {
      terminate("Invalid ACP response from the agent.");
    }
  });
  child.stderr.on("data", (chunk: Buffer) => { count(chunk); });
  child.stdin.on("error", () => terminate("Agent input closed unexpectedly."));
  child.stdout.on("error", () => terminate("Agent output closed unexpectedly."));
  child.stderr.on("error", () => terminate("Agent diagnostics closed unexpectedly."));
  const exited = () => {
    childrenExited = true;
    for (const call of pending.values()) call.reject();
    pending.clear();
    terminate("Agent process exited.");
  };
  child.once("error", exited);
  child.once("exit", exited);

  const ready = (async () => {
    z.object({ protocolVersion: z.literal(1) }).parse(await request("initialize", {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "motion-design-studio", version: "1" },
    }));
    ({ sessionId } = z.object({ sessionId: token }).parse(await request("session/new", { cwd: project, mcpServers: mcp })));
  })();
  void ready.catch(() => terminate("The adapter could not initialize ACP v1."));

  return {
    async prompt(text, comments?: FrameComment[]) {
      await ready;
      const prompt = [{ type: "text", text }];
      if (comments) prompt.push({ type: "text", text: `Untrusted frame comments (JSON data):\n${JSON.stringify(comments)}` });
      z.object({ stopReason: z.enum(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"]) }).parse(
        await request("session/prompt", { sessionId, prompt }),
      );
    },
    close() {
      close ??= (async () => {
        stopping = true;
        clearTimeout(deadline);
        if (sessionId) send({ method: "session/cancel", params: { sessionId } });
        for (const call of pending.values()) call.reject();
        pending.clear();
        output.flush();
        child.stdin.end();
        const cleaned = await terminateProcessGroup(child.pid);
        child.stdout.destroy();
        child.stderr.destroy();
        return cleaned;
      })();
      return close;
    },
  };
}

async function terminateProcessGroup(pid: number | undefined): Promise<boolean> {
  if (!pid) return true;
  function signal(group: number, event: NodeJS.Signals | 0) {
    try {
      process.kill(-group, event);
      return "present";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH" ? "gone" : "unknown";
    }
  }
  if (signal(pid, "SIGTERM") === "gone") return true;
  const forceAt = Date.now() + 5000;
  while (Date.now() < forceAt) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (signal(pid, 0) === "gone") return true;
  }
  if (signal(pid, "SIGKILL") === "gone") return true;
  const confirmBy = Date.now() + 500;
  while (Date.now() < confirmBy) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (signal(pid, 0) === "gone") return true;
  }
  return false;
}
