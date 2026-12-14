import { spawn } from "node:child_process";
import { z } from "zod";
import { type AgentConnection, type AgentLaunch, type FrameComment, projectPath, toolEffect, toolStatus } from "../application/agent-session.js";
import { trackAgentProcesses } from "./agent-process-tree.js";
import type { secretRedaction } from "./redaction.js";

type Callbacks = Parameters<AgentLaunch["connect"]>[0];
type PermissionRequest = { duplicate: boolean; rejectOption?: string; denyPending?(): void };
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
    kind: z.unknown().optional(),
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
      messageId: token.nullish(),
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

const argument = z.string().refine((value) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Keep effects and targets legible in the permission dialog.
  value.trim().length > 0 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value));
const fileInput = z.union([z.strictObject({ path: argument }), z.strictObject({ file_path: argument })]);
const moveInput = z.strictObject({ source: argument, destination: argument });
const executeInput = z.union([argument, z.strictObject({ command: argument })]);
const fetchInput = z.strictObject({ url: argument });
const searchInput = z.union([z.strictObject({ query: argument }), z.strictObject({ pattern: argument })]);
const maxPermissionIds = 4096;

function reviewPermission(tool: z.output<typeof permission>["toolCall"], project: string, redaction: Options["redaction"]) {
  const { redact, display } = redaction;
  const { kind, rawInput, content = [], locations = [] } = tool;
  const paths = locations.map(({ path }) => path);
  for (const item of content) {
    if (kind !== "edit" || item.type !== "diff" || item.path === undefined) return;
    paths.push(item.path);
  }
  const prefix = project.endsWith("/") ? project : `${project}/`;
  const relative = (path: string) => path.startsWith(prefix) ? path.slice(prefix.length) : path;
  let target: string;
  switch (kind) {
    case "read":
    case "edit":
    case "delete": {
      if (rawInput != null) {
        const args = fileInput.safeParse(rawInput).data;
        if (!args) return;
        paths.push("path" in args ? args.path : args.file_path);
      }
      const files = new Set(paths.map(relative));
      if (files.size !== 1) return;
      target = relative(paths[0]);
      break;
    }
    case "move": {
      const args = moveInput.safeParse(rawInput).data;
      if (!args) return;
      const source = relative(args.source);
      const destination = relative(args.destination);
      if (source === destination || paths.map(relative).some((path) => path !== source && path !== destination)) return;
      paths.push(args.source, args.destination);
      target = `${source}\n${destination}`;
      break;
    }
    case "execute": {
      const args = executeInput.safeParse(rawInput).data;
      if (!args || paths.length) return;
      target = typeof args === "string" ? args : args.command;
      break;
    }
    case "fetch": {
      const args = fetchInput.safeParse(rawInput).data;
      if (!args || paths.length || redact(args.url) !== args.url) return;
      const url = URL.parse(args.url);
      if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
      target = url.href;
      break;
    }
    case "search": {
      const args = searchInput.safeParse(rawInput).data;
      if (!args || paths.length) return;
      target = "query" in args ? args.query : args.pattern;
      break;
    }
    default: return;
  }

  if (paths.some((path) => redact(path) !== path || !projectPath.safeParse(relative(path)).success) ||
      redact(tool.title) !== tool.title || display(target) !== target || Buffer.byteLength(target) > 2048) return;
  return { title: display(tool.title).slice(0, 4096), effect: kind, target, canAllow: true };
}

export function connectAcp({
  executable, project, env, mcp, redaction, callbacks,
}: Options): AgentConnection {
  const child = spawn(executable, [], { cwd: project, env, shell: false, detached: true, stdio: "pipe" });
  const processes = trackAgentProcesses(child);
  const output = redaction.stream(callbacks.output);
  const pending = new Map<number, { resolve(value: unknown): void; reject(): void }>();
  const steps = new Map<string, { prompt: number; step: Parameters<Callbacks["step"]>[0] }>();
  const permissions = new Map<string | number, PermissionRequest>();
  const replyPrompts = new Map<string, number>();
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
    const previous = permissions.get(id);
    const request: PermissionRequest = { duplicate: false };
    if (previous) {
      previous.duplicate = true;
      previous.denyPending?.();
    } else if (permissions.size < maxPermissionIds) permissions.set(id, request);
    const parsed = permission.safeParse(params);
    const prompt = activePrompt;
    let selected: string | undefined;
    if (!stopping && sessionId && parsed.success && parsed.data.sessionId === sessionId) {
      const { toolCall, options } = parsed.data;
      const offers = options.filter(({ kind }) => kind === "allow_once");
      const deny = options.find(({ kind }) => kind === "reject_once")?.optionId;
      request.rejectOption = deny;
      // Keep used IDs for the whole session. Once full, deny new requests without evicting any ID.
      const review = prompt && permissions.get(id) === request && offers.length === 1
        ? reviewPermission(toolCall, project, redaction) : undefined;
      if (review) {
        const approval = callbacks.permission(review);
        request.denyPending = approval?.deny;
        const approved = await approval?.decision;
        request.denyPending = undefined;
        if (request.duplicate) return;
        if (!stopping && activePrompt === prompt) selected = approved ? offers[0].optionId : deny;
      } else {
        callbacks.permissionDenied();
        // A conflicting duplicate could reuse the original Allow ID as its Reject ID.
        if (!previous || previous.rejectOption === deny) selected = deny;
      }
    } else if (!stopping) {
      callbacks.permissionDenied();
    }
    send({ id, result: { outcome: selected ? { outcome: "selected", optionId: selected } : { outcome: "cancelled" } } });
  }

  function receiveUpdate(params: unknown) {
    const message = update.safeParse(params);
    if (!message.success || message.data.sessionId !== sessionId) return;
    const value = message.data.update;
    if (value.sessionUpdate === "agent_message_chunk") {
      if (value.messageId) {
        if (!replyPrompts.has(value.messageId)) replyPrompts.set(value.messageId, activePrompt ?? 0);
        if (replyPrompts.get(value.messageId) !== activePrompt) return;
      }
      // ACP v1 has no prompt ID on these notifications. A message ID can identify a
      // previously seen reply, but the active prompt only describes when new chunks arrived.
      if (activePrompt) output.write(value.content.text);
      return;
    }
    if (!activePrompt) return;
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
        activePrompt = undefined;
        output.flush();
        clearTimeout(deadline);
        const cleaned = await processes.stop(() => {
          if (sessionId) send({ method: "session/cancel", params: { sessionId } });
          for (const call of pending.values()) call.reject();
          pending.clear();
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
