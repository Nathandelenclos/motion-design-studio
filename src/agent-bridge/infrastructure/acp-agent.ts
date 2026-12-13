import { spawn } from "node:child_process";
import { z } from "zod";
import type { AgentConnection, AgentLaunch, FrameComment } from "../application/agent-session.js";
import { trackAgentProcesses } from "./agent-process-tree.js";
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
    title: z.string().trim().min(1).max(4096),
    kind: z.enum(["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"]).optional(),
    locations: z.array(z.object({ path: z.string().min(1).max(4096) })).max(32).optional(),
    content: z.array(z.object({
      type: z.string(), path: z.string().min(1).max(4096).optional(),
    }).refine((item) => item.type !== "diff" || item.path !== undefined)).max(32).optional(),
    rawInput: z.unknown().optional(),
  }),
  options: z.array(z.object({
    optionId: token,
    kind: z.enum(["allow_once", "allow_always", "reject_once", "reject_always"]),
  })).max(32).refine((options) => new Set(options.map(({ optionId }) => optionId)).size === options.length),
});
const update = z.object({
  sessionId: token,
  update: z.object({
    sessionUpdate: z.literal("agent_message_chunk"),
    content: z.object({ type: z.literal("text"), text: z.string() }),
  }),
});

const rawObject = z.record(z.string(), z.unknown());
const supplied = (value: unknown) => typeof value === "string" && value.trim().length > 0;

function reviewPermission(tool: z.output<typeof permission>["toolCall"], redact: Options["redaction"]["redact"]) {
  const paths = [...new Set([
    ...(tool.locations?.map(({ path }) => path) ?? []),
    ...(tool.content?.flatMap(({ type, path }) => type === "diff" && path ? [path] : []) ?? []),
  ])];
  const { kind, rawInput } = tool;
  const args = rawObject.safeParse(rawInput).data;
  switch (kind) {
    case "read":
    case "edit":
    case "delete":
      if (!paths.length && !supplied(args?.path) && !supplied(args?.file_path)) return;
      break;
    case "move":
      if (paths.length < 2 && !(supplied(args?.source) && supplied(args?.destination))) return;
      break;
    case "execute":
      if (!supplied(rawInput) && !supplied(args?.command)) return;
      break;
    case "fetch":
      if (!supplied(args?.url)) return;
      break;
    case "search":
      if (!supplied(args?.query) && !supplied(args?.pattern)) return;
      break;
    default: return;
  }

  // Match keys and values before JSON escaping can change the credential bytes.
  let masked = [tool.title, ...paths].some((value) => redact(value) !== value);
  const details = JSON.stringify(rawInput, (key, value: unknown) => {
    if (redact(key) !== key || (typeof value === "string" && redact(value) !== value)) {
      masked = true;
      return "[redacted]";
    }
    return value;
  });
  const targets = paths.map((path) => {
    const encoded = JSON.stringify(path);
    return encoded === `"${path}"` ? path : encoded;
  });
  if (details && rawInput !== null) targets.push(details);
  const target = targets.join("\n");
  if (masked || Buffer.byteLength(target) > 2048) return;
  return { title: tool.title, effect: kind, target, canAllow: true };
}

export function connectAcp({
  executable, project, env, mcp, redaction, callbacks,
}: Options): AgentConnection {
  const child = spawn(executable, [], { cwd: project, env, shell: false, detached: true, stdio: "pipe" });
  const processes = trackAgentProcesses(child);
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
      const offers = options.filter(({ kind }) => kind === "allow_once");
      const deny = options.find(({ kind }) => kind === "reject_once")?.optionId;
      const review = offers.length === 1 ? reviewPermission(toolCall, redaction.redact) : undefined;
      if (review) {
        const approved = await callbacks.permission(review);
        if (!stopping) selected = approved ? offers[0].optionId : deny;
      } else {
        callbacks.permissionDenied();
        selected = deny;
      }
    } else if (!stopping) {
      callbacks.permissionDenied();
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
    if (received >= 1024 * 1024) terminate("Agent reached the 1 MiB output limit.");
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
        const cleaned = await processes.stop(() => {
          if (sessionId) send({ method: "session/cancel", params: { sessionId } });
          for (const call of pending.values()) call.reject();
          pending.clear();
          output.flush();
          child.stdin.end();
        });
        child.stdout.destroy();
        child.stderr.destroy();
        return cleaned;
      })();
      return close;
    },
  };
}
