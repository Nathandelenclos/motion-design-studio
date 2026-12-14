import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { type IncomingMessage, request as httpRequest } from "node:http";
import { text } from "node:stream/consumers";
import { setTimeout as schedule } from "node:timers";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { isolateStudioNode } from "../../../test/fixtures/private-studio-node.js";
import { type AgentEvent, composeStudio } from "../../catalog/compose.js";
import { createStudioApp } from "./apps.js";
import { listenOnLoopback } from "./start.js";

const git = promisify(execFile);
const token = "local-test-bearer";
const comment = 'Keep <b>literal</b>\n$(touch should-not-exist) "quotes" `backticks`.';
const request = "Check the changes";
const multilineCredential = 'synthetic-"provider"\\path\nsecond-line';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const close of cleanup.splice(0).reverse()) await close();
});

function loopbackRequest(url: string, options: {
  method?: string; headers: Record<string, string>; signal?: AbortSignal; body?: string;
}) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const { body, ...connection } = options;
    const request = httpRequest(url, connection, resolve);
    request.once("error", reject);
    request.end(body);
  });
}

async function fixture(mode = "normal", dirty = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "mds-agent-test-")));
  cleanup.push(() => rm(root, { force: true, recursive: true }));
  const project = join(root, "project");
  const config = join(root, "config");
  await mkdir(join(project, "videos", "demo"), { recursive: true });
  await mkdir(config, { mode: 0o700 });
  const executable = join(config, "codex-acp");
  await copyFile(new URL("../../../test/fixtures/fake-studio-agent.mjs", import.meta.url), executable);
  await chmod(executable, 0o700);
  const configurationFile = join(config, "agent.json");
  const configData = { adapter: "codex", executable, credentials: ["OPENAI_API_KEY"] };
  await writeFile(configurationFile, JSON.stringify(configData), { mode: 0o600 });
  vi.stubEnv("OPENAI_API_KEY", mode === "permission-multiline" ? multilineCredential : "fake-agent-credential");
  vi.stubEnv("ANTHROPIC_API_KEY", "other-provider-fixture");
  await writeFile(join(project, "motion.json"), "{}");
  await writeFile(join(project, "videos/demo/video.json"), "{}");
  const commentsPath = join(project, "videos/demo/comments.json");
  const comments = JSON.stringify({ videoSlug: "demo", comments: [{
    status: "open", id: "9f4159e0-c989-4deb-b2c2-089a82dd5cbc", startFrame: 1, endFrame: 2, text: comment,
  }] });
  await writeFile(commentsPath, comments);
  await writeFile(join(project, "tracked.txt"), "Original\n");
  await writeFile(join(project, "agent-mode.txt"), mode);
  await writeFile(join(project, ".gitignore"), "agent-protocol.jsonl\nagent-child.pid\n");
  for (const args of [["init"], ["add", "."], ["-c", "user.name=Studio Test", "-c", "user.email=studio@test.invalid", "-c", "commit.gpgsign=false", "commit", "-m", "Original"]]) {
    await git("/usr/bin/git", args, { cwd: project });
  }
  if (dirty) await writeFile(join(project, "tracked.txt"), "User's existing edit\n");
  const server = await listenOnLoopback();
  const audit = vi.fn();
  const { agent, commands } = composeStudio(project, config, vi.fn(), {
    token, previewCapability: "test-preview-capability", mcpCli: "/fixture/main.mjs", audit,
  });
  const app = createStudioApp({
    origin: server.origin, previewOrigin: "http://127.0.0.1:3101", token, commands,
    changes: new EventTarget(), appDirectory: root, authenticated: async () => {},
    subscribeAgent: agent.subscribe.bind(agent),
  });
  server.route(app.fetch);
  cleanup.push(async () => { await Promise.all([agent.close(), server.close()]); });
  const events: AgentEvent[] = [];
  const connection = new AbortController();
  const stream = await loopbackRequest(`${server.origin}/api/events?agent=1`, {
    headers: { Authorization: `Bearer ${token}` }, signal: connection.signal,
  });
  const read = async () => {
    let tail = "";
    stream.setEncoding("utf8");
    for await (const value of stream) {
      const lines = (tail + value).split("\n\n");
      tail = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("event: agent\ndata: ")) events.push(JSON.parse(line.slice(19)));
      }
    }
  };
  const consuming = read().catch(() => undefined);
  cleanup.push(async () => { connection.abort(); await consuming; });
  async function event<Type extends AgentEvent["type"]>(type: Type) {
    let match: AgentEvent | undefined;
    await vi.waitFor(() => {
      match = events.find((item) => item.type === type);
      const ended = events.find((item) => item.type === "finished");
      expect(match, ended?.reason ?? `Received agent events: ${events.map((item) => item.type).join(", ")}`).toBeDefined();
    });
    return match as Extract<AgentEvent, { type: Type }>;
  }
  const { controller } = await event("ready");
  const post = async (name: string, input: object, approval?: string, origin: string | null = server.origin) => {
    const response = await loopbackRequest(`${server.origin}/api/commands/agent-${name}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`, "Content-Type": "application/json",
        ...(origin === null ? {} : { Origin: origin }),
        ...(approval ? { "X-Studio-Approval": approval } : {}),
      },
      body: JSON.stringify(input),
    });
    const body = await text(response);
    return { status: response.statusCode, data: body ? JSON.parse(body) : undefined };
  };
  const input = { controller, videoSlug: "demo", request };
  const challenge = async () => {
    const response = await post("start", input);
    expect(response.status).toBe(409);
    const { data } = response;
    expect(data.code, data.message).toBe("confirmation-required");
    expect(data.preview.comments[0].text).toBe(comment);
    expect(data.preview.project).toBe("project");
    return data.approval as string;
  };
  const protocol = async () => {
    const contents = await readFile(join(project, "agent-protocol.jsonl"), "utf8").catch(() => "");
    return contents.trimEnd().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  };
  return {
    input, event, events, post, project, challenge, protocol, connection, comments, commentsPath,
    configurationFile, configData, audit,
  };
}

describe("Studio agent launch", () => {
  let restoreNode: (() => Promise<void>) | undefined;

  beforeAll(async () => { restoreNode = await isolateStudioNode(); });
  afterAll(async () => { await restoreNode?.(); });

  it("only starts on confirmation and sends comments literally as a separate ACP text block", async () => {
    const app = await fixture();
    const approval = await app.challenge();
    expect(await app.protocol()).toEqual([]);
    const launch = await app.post("start", app.input, approval);
    expect(launch.status).toBe(200);
    await app.event("idle");
    const protocol = await app.protocol();
    expect(protocol[0]).toMatchObject({ spawn: app.project });
    expect(protocol[0].env).toContain("OPENAI_API_KEY");
    expect(protocol[0].env).not.toContain("ANTHROPIC_API_KEY");
    const opened = protocol.find(({ method }) => method === "session/new");
    expect(opened.params.mcpServers[0].args).toEqual([
      "/fixture/main.mjs", "mcp", "--project", app.project, "--studio-agent-reads", "script,status,costs",
    ]);
    const { prompt } = protocol.find(({ method }) => method === "session/prompt").params;
    expect(prompt[0]).toEqual({ type: "text", text: request });
    expect(JSON.parse(prompt[1].text.split("\n")[1])[0].text).toBe(comment);
    const text = app.events.flatMap((event) => event.type === "output" ? [event.text] : []).join("");
    expect(text).toContain("[redacted] <b>Agent output</b>");
    expect(text).not.toContain("fake-agent-credential");
    expect((await app.post("start", app.input, approval)).status).toBe(409);
    expect((await app.protocol()).filter(({ spawn }) => spawn)).toHaveLength(1);
  });

  it("refuses a runtime installed in a group-writable directory", async () => {
    const app = await fixture();
    const directory = dirname(process.execPath);
    await chmod(directory, 0o770);
    try {
      const response = await app.post("start", app.input);
      expect(response.status).toBe(409);
      expect(response.data).toMatchObject({
        code: "conflict", message: expect.stringContaining("trusted Claude Code or Codex ACP adapter"),
      });
      expect(response.data).not.toHaveProperty("approval");
      expect(await app.protocol()).toEqual([]);
    } finally {
      await chmod(directory, 0o700);
    }
  });

  it("rejects a forged approval without spawning", async () => {
    const app = await fixture();
    expect((await app.post("start", app.input, "forged")).status).toBe(409);
    expect(await app.protocol()).toEqual([]);
  });

  it("requires the exact Studio origin for agent commands", async () => {
    const app = await fixture();
    expect((await app.post("start", app.input, undefined, "null")).status).toBe(403);
    expect((await app.post("start", app.input, undefined, null)).status).toBe(403);
    expect(await app.protocol()).toEqual([]);
  });

  it("rejects an expired approval without spawning", async () => {
    const app = await fixture();
    const stale = await app.challenge();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 120_001);
    try {
      expect((await app.post("start", app.input, stale)).status).toBe(409);
    } finally {
      clock.mockRestore();
    }
    expect(await app.protocol()).toEqual([]);
  });

  it("requires a fresh approval when the comments change", async () => {
    const app = await fixture();
    const changed = await app.challenge();
    await writeFile(app.commentsPath, app.comments.replace("literal", "changed"));
    expect((await app.post("start", app.input, changed)).status).toBe(409);
    expect(await app.protocol()).toEqual([]);
  });

  it("rejects an explicitly empty MCP policy path without spawning", async () => {
    const app = await fixture();
    await writeFile(app.configurationFile, JSON.stringify({ ...app.configData, mcpAllowlist: "" }));
    const response = await app.post("start", app.input);
    expect(response.data).toMatchObject({ code: "conflict" });
    expect(response.data).not.toHaveProperty("approval");
    expect(await app.protocol()).toEqual([]);
  });

  it.each([
    { tools: [], expected: "" }, { tools: ["script"], expected: "script" },
  ])("passes the exact external MCP policy $tools to the session", async ({ tools, expected }) => {
    const app = await fixture();
    const mcpAllowlist = join(dirname(app.configurationFile), "allowed.json");
    await writeFile(mcpAllowlist, JSON.stringify(tools), { mode: 0o600 });
    await writeFile(app.configurationFile, JSON.stringify({ ...app.configData, mcpAllowlist }));
    expect((await app.post("start", app.input, await app.challenge())).status).toBe(200);
    await app.event("idle");
    const opened = (await app.protocol()).find(({ method }) => method === "session/new");
    expect(opened.params.mcpServers[0].args.slice(-2)).toEqual(["--studio-agent-reads", expected]);
  });

  it("requires a fresh approval when the adapter configuration changes", async () => {
    const app = await fixture();
    const previous = await app.challenge();
    await writeFile(app.configurationFile, JSON.stringify({ ...app.configData, credentials: [] }));
    expect((await app.post("start", app.input, previous)).status).toBe(409);
    expect(await app.protocol()).toEqual([]);
  });

  it("refuses to send a known credential from a request or open comment", async () => {
    const app = await fixture();
    const request = await app.post("start", { ...app.input, request: "Use fake-agent-credential." });
    expect(request.data).toMatchObject({ code: "conflict" });
    expect(request.data).not.toHaveProperty("approval");
    await writeFile(app.commentsPath, app.comments.replace("literal", "fake-agent-credential"));
    const commentRequest = await app.post("start", app.input);
    expect(commentRequest.data).toMatchObject({ code: "conflict" });
    expect(commentRequest.data).not.toHaveProperty("approval");
    expect(await app.protocol()).toEqual([]);
  });

  it("reserves the only session before a concurrent confirmation can spawn", async () => {
    const app = await fixture("hold");
    const first = await app.challenge();
    const second = await app.challenge();
    const responses = await Promise.all([app.post("start", app.input, first), app.post("start", app.input, second)]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    await app.event("output");
    expect((await app.protocol()).filter(({ spawn }) => spawn)).toHaveLength(1);
  });

  it.each([false, true])("relays a permission and accepts exactly one answer (allow = %s)", async (allow) => {
    const app = await fixture("permission-summary");
    await app.post("start", app.input, await app.challenge());
    const pending = await app.event("permission");
    expect(pending.request).toMatchObject({ title: "Edit scene", effect: "edit", target: "tracked.txt" });
    expect(JSON.stringify(pending)).not.toContain("hidden payload");
    const answer = { controller: app.input.controller, session: pending.session, permission: pending.id, allow };
    expect((await app.post("permission", { ...answer, controller: pending.session })).status).toBe(409);
    expect((await app.post("permission", answer)).status).toBe(200);
    expect((await app.post("permission", { ...answer, allow: !allow })).status).toBe(409);
    expect(await app.event("permission-ended")).toMatchObject({ id: pending.id, outcome: allow ? "approved" : "denied" });
    expect(await app.event("output")).toMatchObject({ text: allow ? "Permission accepted." : "Permission denied." });
  });

  it.each(["incomplete", "opaque", "long", "ambiguous", "path"])("denies %s permission requests without offering approval", async (kind) => {
    const app = await fixture(`permission-${kind}`);
    await app.post("start", app.input, await app.challenge());
    expect(await app.event("output")).toMatchObject({ text: "Permission denied." });
    expect(app.events.some(({ type }) => type === "permission")).toBe(false);
  });

  it.each([
    "read-multiple", "edit-extra", "unknown-kind", "missing-kind", "execute-cwd", "execute-location",
    "execute-bidi", "fetch-credentials", "fetch-scheme", "move-missing-direction", "id-budget",
  ])("rejects %s once and audits the refusal", async (mode) => {
    const app = await fixture(`permission-${mode}`);
    const { data: { session } } = await app.post("start", app.input, await app.challenge());
    await app.event("idle");
    const response = (await app.protocol()).find(({ id, result }) => id === "permit-fake" && result);
    expect(response?.result.outcome).toEqual({ outcome: "selected", optionId: "deny" });
    expect(app.events.some(({ type }) => type === "permission")).toBe(false);
    expect(app.audit).toHaveBeenCalledWith(session, "permission-denied");
  });

  it.each([
    ["execute", "git status --short"],
    ["fetch", "https://example.test/asset"],
    ["search", "fixture"],
    ["move", "tracked.txt\nmoved.txt"],
  ])("summarizes the validated %s target", async (effect, target) => {
    const app = await fixture(`permission-${effect}`);
    await app.post("start", app.input, await app.challenge());
    expect((await app.event("permission")).request).toMatchObject({ effect, target, canAllow: true });
  });

  it("bounds the permission title after path masking expands it", async () => {
    const app = await fixture("permission-display-title");
    await app.post("start", app.input, await app.challenge());
    const { request } = await app.event("permission");
    expect(request.title).toBe(`${"x".repeat(4094)} [`);
  });

  it("rejects a duplicate permission ID from an earlier turn", async () => {
    const app = await fixture("permission-duplicate-turn");
    const { data: { session } } = await app.post("start", app.input, await app.challenge());
    const { id } = await app.event("permission");
    await app.post("permission", { controller: app.input.controller, session, permission: id, allow: true });
    await app.event("idle");
    await app.post("message", { controller: app.input.controller, session, text: "Next turn" });
    await vi.waitFor(() => expect(app.events.filter(({ type }) => type === "idle")).toHaveLength(2));
    const answers = (await app.protocol()).filter(({ id, result }) => id === "permit-fake" && result);
    expect(answers.map(({ result }) => result.outcome.optionId)).toEqual(["allow", "deny"]);
    expect(app.events.filter(({ type }) => type === "permission")).toHaveLength(1);
  });

  it("rejects a duplicate while the first permission is pending", async () => {
    const app = await fixture("permission-duplicate-pending");
    await app.post("start", app.input, await app.challenge());
    await app.event("idle");
    const answers = (await app.protocol()).filter(({ id, result }) => id === "permit-fake" && result);
    expect(answers.map(({ result }) => result.outcome.optionId)).toEqual(["deny"]);
  });

  it("closes a duplicate permission in Studio before the turn ends", async () => {
    const app = await fixture("permission-duplicate-open-turn");
    await app.post("start", app.input, await app.challenge());
    const { id, session } = await app.event("permission");
    await app.event("output");
    expect((await app.post("permission", {
      controller: app.input.controller, session, permission: id, allow: true,
    })).status).toBe(409);
    expect(await app.event("permission-ended")).toMatchObject({ id, outcome: "denied" });
    expect(app.audit).not.toHaveBeenCalledWith(session, "permission-allowed");
    expect(app.events.some(({ type }) => type === "idle")).toBe(false);
    const answers = (await app.protocol()).filter(({ id, result }) => id === "permit-fake" && result);
    expect(answers.map(({ result }) => result.outcome)).toEqual([{ outcome: "selected", optionId: "deny" }]);
  });

  it("audits the refusal of a seventeenth simultaneous permission", async () => {
    const app = await fixture("permission-pending-limit");
    const { data: { session } } = await app.post("start", app.input, await app.challenge());
    await app.event("idle");
    const response = (await app.protocol()).find(({ id, result }) => id === "permit-fake" && result);
    expect(response?.result.outcome).toEqual({ outcome: "selected", optionId: "deny" });
    expect(app.events.filter(({ type }) => type === "permission")).toHaveLength(16);
    expect(app.audit.mock.calls.filter(([id, decision]) => id === session && decision === "permission-denied")).toHaveLength(1);
  });

  it("cancels a duplicate whose reject option would allow the original request", async () => {
    const app = await fixture("permission-duplicate-conflict");
    await app.post("start", app.input, await app.challenge());
    await app.event("idle");
    const answers = (await app.protocol()).filter(({ id, result }) => id === "permit-fake" && result);
    expect(answers.map(({ result }) => result.outcome)).toEqual([{ outcome: "cancelled" }]);
  });

  it("keeps a multiline credential out of permission events, including its escaped representation", async () => {
    const app = await fixture("permission-multiline");
    await app.post("start", app.input, await app.challenge());
    expect(await app.event("output")).toMatchObject({ text: "Permission denied." });
    expect(JSON.stringify(app.events)).not.toContain("second-line");
    expect(app.events.some(({ type }) => type === "permission")).toBe(false);
  });

  it("denies an unanswered permission when its decision window expires", async () => {
    const app = await fixture("permission");
    vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay, ...args) =>
      schedule(callback, delay === 30_000 ? 50 : delay, ...args));
    await app.post("start", app.input, await app.challenge());
    const pending = await app.event("permission");
    expect(await app.event("permission-ended")).toMatchObject({ id: pending.id, outcome: "expired" });
    expect(app.audit).toHaveBeenCalledWith(pending.session, "permission-expired");
    expect(app.audit).not.toHaveBeenCalledWith(pending.session, "permission-denied");
    expect((await app.post("permission", {
      controller: app.input.controller, session: pending.session, permission: pending.id, allow: true,
    })).status).toBe(409);
    expect(await app.event("output")).toMatchObject({ text: "Permission denied." });
  });

  it("ends the session at exactly 1 MiB of combined stdout and stderr", async () => {
    const app = await fixture("limit");
    await app.post("start", app.input, await app.challenge());
    expect(await app.event("finished")).toMatchObject({
      reason: "Agent reached the 1 MiB output limit.", cleanupUncertain: false,
    });
    expect(app.events.some(({ type }) => type === "output")).toBe(false);
  });

  async function runningChild(project: string) {
    const file = join(project, "agent-child.pid");
    const pid = await vi.waitFor(async () => Number(await readFile(file, "utf8")));
    cleanup.push(async () => {
      try { process.kill(pid, "SIGKILL"); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    });
    return pid;
  }

  async function childExited(pid: number) {
    const { stdout } = await git("/bin/ps", ["-o", "state=", "-p", String(pid)])
      .catch((error: NodeJS.ErrnoException) => {
        if (Number(error.code) !== 1) throw error;
        return { stdout: "" };
      });
    expect(stdout.trim()).toMatch(/^(?:Z.*)?$/);
  }

  it("terminates a detached child without help from the adapter on disconnect", async () => {
    const app = await fixture("detached");
    await app.post("start", app.input, await app.challenge());
    await app.event("output");
    const pid = await runningChild(app.project);
    app.connection.abort();
    await vi.waitFor(() => childExited(pid));
  });

  it("force-kills an independently grouped child that ignores TERM before admitting a new launch", async () => {
    const app = await fixture("ignore-term");
    const { data: started } = await app.post("start", app.input, await app.challenge());
    await app.event("output");
    const pid = await runningChild(app.project);
    const stop = app.post("stop", { controller: app.input.controller, session: started.session });
    await vi.waitFor(() => readFile(join(app.project, "agent-child.term"), "utf8"));
    const refused = await app.post("start", app.input);
    expect(refused.data.code).toBe("conflict");
    expect((await stop).status).toBe(200);
    await childExited(pid);
    expect(await app.event("finished")).toMatchObject({ cleanupUncertain: false });
    expect(await app.challenge()).toEqual(expect.any(String));
  }, 10_000);

  it("reports the diff and warns about attributing edits from a dirty worktree", async () => {
    const app = await fixture("normal", true);
    await app.post("start", app.input, await app.challenge());
    await app.event("idle");
    const started = app.events.find(({ type }) => type === "started");
    if (!started || !("session" in started)) throw new Error("Session did not start.");
    expect((await app.post("stop", { controller: app.input.controller, session: started.session })).status).toBe(200);
    const result = await app.event("finished");
    expect(result.review).toMatchObject({ priorEdits: true, uncertain: true });
    expect(result.review.unstaged?.files).toEqual([expect.objectContaining({
      path: "tracked.txt", additions: 1, removals: 1,
      lines: expect.arrayContaining(["+Changed by fake agent", "-Original"]),
    })]);
  });

  it("orders accepted messages, reply chunks and scoped tool updates without exposing raw payloads", async () => {
    const app = await fixture("thread");
    const { data: { session } } = await app.post("start", app.input, await app.challenge());
    await app.event("idle");
    expect((await app.post("message", {
      controller: app.input.controller, session, text: "Second <b>message</b>",
    })).status).toBe(200);
    await vi.waitFor(() => expect(app.events.filter(({ type }) => type === "idle")).toHaveLength(2));
    const turns = app.events.filter((event) => event.type === "message");
    expect(turns).toEqual([
      { type: "message", session, turn: 1, text: request },
      { type: "message", session, turn: 2, text: "Second <b>message</b>" },
    ]);
    const chunks = app.events.filter((event) => event.type === "output");
    for (const message of turns) {
      const reply = chunks.filter(({ turn }) => turn === message.turn);
      expect(reply.length).toBeGreaterThan(1);
      expect(app.events.indexOf(reply[0])).toBeGreaterThan(app.events.indexOf(message));
      expect(reply.map(({ text }) => text).join("")).toContain("[redacted] <b>Agent output</b>");
    }
    const steps = app.events.filter((event) => event.type === "tool-step");
    expect(steps.map(({ status }) => status)).toEqual(["pending", "in_progress", "completed"]);
    expect(new Set(steps.map(({ id }) => id)).size).toBe(1);
    expect(new Set(app.events.map(({ type }) => type))).toEqual(new Set([
      "ready", "started", "message", "working", "output", "tool-step", "idle",
    ]));
    await writeFile(join(app.project, "binary.dat"), Buffer.from([0, 1, 2]));
    await git("/usr/bin/git", ["add", "--", "binary.dat", "untracked\nambiguous.txt"], { cwd: app.project });
    await app.post("stop", { controller: app.input.controller, session });
    const result = await app.event("finished");
    expect(result.review.untracked).toEqual(["untracked.txt"]);
    expect(result.review.staged).toEqual({
      files: [{ path: "binary.dat", additions: 0, removals: 0, lines: null }], omitted: true,
    });
    expect(result.review.unstaged?.files[0]?.lines).toEqual(expect.arrayContaining(["+[redacted]", "+[path]"]));
    const serialized = JSON.stringify(app.events);
    for (const hidden of [app.project, "fake-agent-credential", "hidden payload", "foreign reply", "untrusted challenge", "ambiguous.txt"]) {
      expect(serialized).not.toContain(hidden);
    }
  });

  it("masks a credential prefix before the next turn can complete it", async () => {
    const app = await fixture("turn-secret");
    const { data: { session } } = await app.post("start", app.input, await app.challenge());
    await app.event("idle");
    await app.post("message", { controller: app.input.controller, session, text: "Next turn" });
    await vi.waitFor(() => expect(app.events.filter(({ type }) => type === "idle")).toHaveLength(2));
    const output = app.events.filter((event) => event.type === "output");
    expect(output.filter(({ turn }) => turn === 1).map(({ text }) => text).join("")).toBe("Reply: [redacted]");
    expect(output.map(({ text }) => text).join("")).not.toContain("fake-agent-credential");
  });

  it("masks a pending credential prefix on Stop", async () => {
    const app = await fixture("pending-secret");
    const { data: { session } } = await app.post("start", app.input, await app.challenge());
    await app.event("output");
    await app.post("stop", { controller: app.input.controller, session });
    await app.event("finished");
    expect(app.events.filter((event) => event.type === "output").map(({ text }) => text).join("")).toBe("Reply: [redacted]");
  });

  it("keeps a pending credential prefix private when the controlling stream disconnects", async () => {
    const app = await fixture("pending-secret");
    const { data: { session } } = await app.post("start", app.input, await app.challenge());
    await app.event("output");
    app.connection.abort();
    await vi.waitFor(() => expect(app.audit).toHaveBeenCalledWith(session, "Controller disconnected."));
    expect(app.events.filter((event) => event.type === "output").map(({ text }) => text).join("")).toBe("Reply: ");
  });

  it("drops tagged late chunks received between turns and during a later turn", async () => {
    const app = await fixture("late-chunks");
    const { data: { session } } = await app.post("start", app.input, await app.challenge());
    await app.event("idle");
    await app.post("message", { controller: app.input.controller, session, text: "Next turn" });
    await vi.waitFor(() => expect(app.events.filter(({ type }) => type === "idle")).toHaveLength(2));
    expect(app.events.filter((event) => event.type === "output")).toEqual([
      { type: "output", session, turn: 1, text: "First reply." },
      { type: "output", session, turn: 2, text: "Second reply." },
    ]);
  });
});
