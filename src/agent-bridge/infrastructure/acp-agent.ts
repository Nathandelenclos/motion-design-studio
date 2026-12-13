import { spawn } from "node:child_process";
import { z } from "zod";
import { type AgentConnection, type AgentLaunch, type FrameComment, projectPath, toolEffect, toolStatus } from "../application/agent-session.js";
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
const title = z.string().trim().min(1).max(4096);
const stepId = z.string().min(1).max(128).regex(/^[\w.:-]+$/u);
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
    title,
    kind: toolEffect,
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
  update: z.discriminatedUnion("sessionUpdate", [
    z.object({
      sessionUpdate: z.literal("agent_message_chunk"),
      content: z.object({ type: z.literal("text"), text: z.string() }),
    }),
    z.object({
      sessionUpdate: z.literal("tool_call"),
      toolCallId: stepId, title, kind: toolEffect, status: toolStatus.nullish(),
    }),
    z.object({
      sessionUpdate: z.literal("tool_call_update"),
      toolCallId: stepId, title: title.nullish(), kind: toolEffect.nullish(), status: toolStatus.nullish(),
    }),
  ]),
});

const rawObject = z.record(z.string(), z.unknown());
const supplied = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function reviewPermission(tool: z.output<typeof permission>["toolCall"], project: string, redaction: Options["redaction"]) {
  const { redact, display } = redaction;
  const paths = [
    ...(tool.locations?.map(({ path }) => path) ?? []),
    ...(tool.content?.flatMap(({ type, path }) => type === "diff" && path ? [path] : []) ?? []),
  ];
  const { kind, rawInput } = tool;
  const args = rawObject.safeParse(rawInput).data;
  const targets: string[] = [];
  switch (kind) {
    case "read":
    case "edit":
    case "delete":
      for (const candidate of [args?.path, args?.file_path]) {
        if (typeof candidate === "string") paths.push(candidate);
      }
      if (!paths.length) return;
      break;
    case "move":
      if (typeof args?.source === "string" && typeof args.destination === "string") paths.unshift(args.source, args.destination);
      break;
    case "execute": {
      const command = typeof rawInput === "string" ? rawInput : args?.command;
      if (!supplied(command) || (args && Object.keys(args).length !== 1)) return;
      targets.push(command);
      break;
    }
    case "fetch": {
      if (!supplied(args?.url) || Object.keys(args ?? {}).length !== 1) return;
      const url = URL.parse(args.url);
      if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
      targets.push(args.url);
      break;
    }
    case "search": {
      const query = args?.query ?? args?.pattern;
      if (!supplied(query) || Object.keys(args ?? {}).length !== 1) return;
      targets.push(query);
      break;
    }
  }

  // Inspect before JSON escaping can change the credential bytes.
  let masked = redact(tool.title) !== tool.title;
  JSON.stringify(rawInput, (key, value: unknown) => {
    masked ||= redact(key) !== key || (typeof value === "string" && redact(value) !== value);
    return value;
  });
  const prefix = project.endsWith("/") ? project : `${project}/`;
  const relative = [...new Set(paths.map((path) => path.startsWith(prefix) ? path.slice(prefix.length) : path))];
  if (paths.some((path) => redact(path) !== path) ||
      relative.some((path) => !projectPath.safeParse(path).success) ||
      (kind === "move" && relative.length !== 2)) return;
  targets.push(...relative);
  const target = targets.join("\n");
  if (masked || display(target) !== target || Buffer.byteLength(target) > 2048) return;
  return { title: display(tool.title), effect: kind, target, canAllow: true };
}

export function connectAcp({
  executable, project, env, mcp, redaction, callbacks,
}: Options): AgentConnection {
  const child = spawn(executable, [], { cwd: project, env, shell: false, detached: true, stdio: "pipe" });
  const processes = trackAgentProcesses(child);
  const output = redaction.stream(callbacks.output);
  const pending = new Map<number, { resolve(value: unknown): void; reject(): void }>();
  const steps = new Map<string, { prompt: number; step: Parameters<Callbacks["step"]>[0] }>();
  const permissions = new Set<string | number>();
  let requestId = 0;
  let received = 0;
  let childrenExited = false;
  let stopping = false;
  let close: Promise<boolean> | undefined;
  let sessionId: string | undefined;
  let activePrompt: number | undefined;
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
    if (method === "session/prompt") activePrompt = id;
    pending.set(id, { resolve, reject: () => reject(new Error("Agent request failed.")) });
    send({ id, method, params });
  });

  async function answerPermission(id: string | number, params: unknown) {
    const parsed = permission.safeParse(params);
    const prompt = activePrompt;
    let selected: string | undefined;
    if (!stopping && prompt && sessionId && parsed.success && parsed.data.sessionId === sessionId) {
      const { toolCall, options } = parsed.data;
      const offers = options.filter(({ kind }) => kind === "allow_once");
      const deny = options.find(({ kind }) => kind === "reject_once")?.optionId;
      const review = offers.length === 1 ? reviewPermission(toolCall, project, redaction) : undefined;
      if (review) {
        const approved = await callbacks.permission(review);
        if (!stopping && activePrompt === prompt) selected = approved ? offers[0].optionId : deny;
      } else {
        callbacks.permissionDenied();
        selected = deny;
      }
    } else if (!stopping) {
      callbacks.permissionDenied();
    }
    send({ id, result: { outcome: selected ? { outcome: "selected", optionId: selected } : { outcome: "cancelled" } } });
  }

  function receiveUpdate(params: unknown) {
    const message = update.safeParse(params);
    if (!activePrompt || !message.success || message.data.sessionId !== sessionId) return;
    const value = message.data.update;
    if (value.sessionUpdate === "agent_message_chunk") return output.write(value.content.text);
    const current = steps.get(value.toolCallId);
    if (value.sessionUpdate === "tool_call") {
      if (current) return;
      const step = {
        id: steps.size + 1, title: redaction.display(value.title).slice(0, 4096),
        kind: value.kind, status: value.status ?? "pending" as const,
      };
      steps.set(value.toolCallId, { prompt: activePrompt, step });
      callbacks.step(step);
    } else if (current?.prompt === activePrompt && (!value.kind || value.kind === current.step.kind) && value.status &&
      current.step.status !== "completed" && current.step.status !== "failed" && value.status !== "pending" &&
      value.status !== current.step.status) {
      current.step = { ...current.step, status: value.status };
      callbacks.step(current.step);
    }
  }

  function receive(line: Buffer) {
    const packet = envelope.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)));
    if (packet.method === "session/request_permission" && packet.id !== undefined) {
      if (permissions.has(packet.id)) return;
      permissions.add(packet.id);
      void answerPermission(packet.id, packet.params).catch(() => terminate("Invalid agent permission request."));
    } else if (packet.method === "session/update" && packet.id === undefined) {
      receiveUpdate(packet.params);
    } else if (packet.method && packet.id !== undefined) {
      send({ id: packet.id, error: { code: -32601, message: "Client capability unavailable." } });
    } else if (!packet.method && typeof packet.id === "number") {
      const call = pending.get(packet.id);
      pending.delete(packet.id);
      if (packet.id === activePrompt) {
        activePrompt = undefined;
        output.flush();
      }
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
