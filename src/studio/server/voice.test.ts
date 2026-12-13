import { writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { composeInit, composeMcpCatalog, composeSpending, composeStudio, composeVoice, readPaidCall } from "../../catalog/compose.js";
import { FakeSpeechSynthesizer, fakeSynthesis, oneSecondWav } from "../../../test/fixtures/fake-speech-synthesizer.js";
import { createStudioApp } from "./apps.js";
import { listenOnLoopback } from "./start.js";

const origin = "http://127.0.0.1:3100";
const launchToken = "voice-launch";
const input = { videoSlug: "example", maxCost: 20 };
const marker = "fake-provider-credential-canary";

function loopbackRequest(url: string, init: RequestInit) {
  return new Promise<Response>((resolve, reject) => {
    const request = httpRequest(url, {
      method: init.method, signal: init.signal ?? undefined,
      headers: Object.fromEntries(new Headers(init.headers)),
    }, (response) => {
      const body = Readable.toWeb(response) as ReadableStream<Uint8Array>;
      resolve(new Response(body, { status: response.statusCode }));
    });
    request.once("error", reject);
    request.end(init.body);
  });
}

function studioRequests(app: ReturnType<typeof createStudioApp>, base = origin, token = launchToken, overHttp = false) {
  const headers = { Host: new URL(base).host, Origin: base, Authorization: `Bearer ${token}` };
  const request = (path: string, init: RequestInit) =>
    overHttp ? loopbackRequest(`${base}${path}`, init) : app.request(`${base}${path}`, init);
  function post(body: unknown = input, approval?: string, init?: RequestInit) {
    return request("/api/commands/voice", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", ...(approval && { "X-Studio-Approval": approval }) },
      body: JSON.stringify(body),
      ...init,
    });
  }
  async function events() {
    const response = await request("/api/events?voice=1", { headers });
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Missing voice stream.");
    const decoder = new TextDecoder();
    let pending = "";
    return {
      async read() {
        while (!pending.includes("\n\n")) {
          const chunk = await reader.read();
          if (chunk.done) return;
          pending += decoder.decode(chunk.value, { stream: true });
        }
        const end = pending.indexOf("\n\n");
        const frame = pending.slice(0, end);
        pending = pending.slice(end + 2);
        return frame;
      },
      cancel: () => reader.cancel(),
    };
  }
  return { post, events, headers: { ...headers, "Content-Type": "application/json" } };
}

describe("Studio voice approval", () => {
  let project: string;
  let configuration: string;
  let scriptPath: string;
  let audioPath: string;

  beforeEach(async () => {
    configuration = await mkdtemp(join(tmpdir(), "mds-studio-voice-"));
    project = join(configuration, "project");
    await composeInit({ load: async () => [] }).run({ directory: project, install: false });
    scriptPath = join(project, "videos/example/script.json");
    audioPath = join(project, "videos/example/audio/narration-intro.wav");
    await mkdir(join(project, "videos/example/audio"), { recursive: true });
    await script("Hello");
    await budget(20);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(configuration, { recursive: true, force: true });
  });

  async function script(...narration: string[]) {
    const saved = JSON.parse(await readFile(scriptPath, "utf8"));
    saved.scenes = narration.map((text, index) => ({
      ...saved.scenes[0], id: index === 0 ? "intro" : "second", narration: text,
    }));
    await writeFile(scriptPath, JSON.stringify(saved));
  }

  async function budget(usdMicros?: number) {
    const path = join(project, "motion.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify({ ...manifest, budget: usdMicros === undefined ? undefined : { usdMicros } }));
  }

  function launch(fake: FakeSpeechSynthesizer, options: {
    token?: string; signal?: AbortSignal; server?: Awaited<ReturnType<typeof listenOnLoopback>>;
  } = {}) {
    const { token = launchToken, signal, server } = options;
    const base = server?.origin ?? origin;
    const { commands } = composeStudio(project, configuration, vi.fn(), undefined, composeVoice(fake));
    const trace = vi.fn();
    const changes = new EventTarget();
    const app = createStudioApp({
      origin: base, previewOrigin: "http://127.0.0.1:3101", token, commands, appDirectory: project,
      changes, authenticated: async () => {}, trace, signal,
    });
    const { post, events, headers } = studioRequests(app, base, token, Boolean(server));
    async function challenge(body: unknown = input) {
      const response = await post(body);
      expect(response.status).toBe(409);
      const data = await response.json();
      expect(data).toMatchObject({ code: "confirmation-required", approval: expect.any(String) });
      return data;
    }
    return { app, post, challenge, events, trace, changes, headers };
  }

  it("quotes a shared generation once without creating files, claims, or contacting the provider", async () => {
    await script("Hello", "Hello");
    const fake = new FakeSpeechSynthesizer();
    const { post } = launch(fake);
    const before = (await readdir(project, { recursive: true })).sort();
    expect(await (await post({ ...input, estimateOnly: true })).json()).toMatchObject({
      estimate: 10, remainingBudget: 20, provider: "openai", scenes: ["intro", "second"], replacements: [],
    });
    expect((await readdir(project, { recursive: true })).sort()).toEqual(before);
    expect(fake.attempts).toBe(0);
  });

  it("previews the estimate, ceiling and budget before requesting approval", async () => {
    await script("Hello", "Hello");
    const fake = new FakeSpeechSynthesizer();
    const { challenge } = launch(fake);
    const before = (await readdir(project, { recursive: true })).sort();
    expect((await challenge()).preview).toMatchObject({
      operation: "generate-narration", provider: "openai", scenes: ["intro", "second"],
      replacements: [], estimate: 10, maxCost: 20, remainingBudget: 20, canExecute: true,
    });
    expect((await readdir(project, { recursive: true })).sort()).toEqual(before);
    expect(fake.attempts).toBe(0);
  });

  it("keeps voice generation out of MCP discovery", () => {
    expect(composeMcpCatalog(project).tools.map(({ name }) => name)).not.toContain("voice");
  });

  it("blocks execution when there is no configured budget", async () => {
    await budget();
    const fake = new FakeSpeechSynthesizer();
    const { post } = launch(fake);
    expect(await (await post({ ...input, estimateOnly: true })).json()).toMatchObject({
      canExecute: false, remainingBudget: null,
    });
    expect(await (await post()).json()).toMatchObject({
      code: "budget-exceeded", estimate: 10, remainingBudget: null,
    });
    expect(fake.attempts).toBe(0);
  });

  it.each([true, false])("blocks voice when the estimate is unknown (estimateOnly=%s)", async (estimateOnly) => {
    const fake = new FakeSpeechSynthesizer();
    vi.spyOn(fake, "estimate").mockReturnValue(Number.NaN as ReturnType<typeof fake.estimate>);
    const { post } = launch(fake);
    const response = await post({ ...input, estimateOnly });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ code: "check-failed", message: "The narration estimate is unavailable." });
    expect(fake.attempts).toBe(0);
    expect(await composeSpending(project, configuration).costs.execute()).toMatchObject({
      total: 0, reserved: 0, openCalls: [],
    });
  });

  it("consumes approval once under concurrent reuse", async () => {
    const fake = new FakeSpeechSynthesizer();
    const { post, challenge } = launch(fake);
    const { approval } = await challenge();
    const responses = await Promise.all([post(input, approval), post(input, approval)]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(await responses.find(({ ok }) => ok)?.json()).toMatchObject({ result: { clips: [
      { path: "videos/example/audio/narration-intro.wav" },
    ] } });
    expect((await post(input, approval)).status).toBe(409);
    expect(fake.attempts).toBe(1);
  });

  it("settles the reported cost after approved narration", async () => {
    const { post, challenge } = launch(new FakeSpeechSynthesizer());
    const { approval } = await challenge();
    expect((await post(input, approval)).status).toBe(200);
    expect(await composeSpending(project, configuration).costs.execute()).toMatchObject({ total: 5, reserved: 0 });
  });

  it.each(["ceiling", "script", "sidecar", "script during reservation", "launch", "expiry", "origin"])(
    "refuses a changed %s without contacting the provider", async (change) => {
      const fake = new FakeSpeechSynthesizer();
      const session = launch(fake);
      const { approval } = await session.challenge();
      if (change === "script") await writeFile(scriptPath, `\n${await readFile(scriptPath, "utf8")}`);
      if (change === "sidecar") await writeFile(audioPath.replace(/\.wav$/, ".json"), "{}");
      if (change === "script during reservation") {
        const updated = `\n${await readFile(scriptPath, "utf8")}`;
        session.changes.addEventListener("voice", () => writeFileSync(scriptPath, updated), { once: true });
      }
      const other = change === "launch" ? launch(fake, { token: "other-launch" }) : session;
      const spending = composeSpending(project, configuration);
      const before = await spending.costs.execute();
      const clock = change === "expiry" ? vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_001) : undefined;
      try {
        const response = await other.post(
          change === "ceiling" ? { ...input, maxCost: 19 } : input,
          approval,
          change === "origin" ? { headers: { ...session.headers, Origin: "null" } } : undefined,
        );
        expect(response.status).toBe(change === "origin" ? 403 : 409);
      } finally {
        clock?.mockRestore();
      }
      expect(fake.attempts).toBe(0);
      expect(await spending.costs.execute()).toEqual(before);
    },
  );

  it("refuses a changed budget after a competing reservation", async () => {
    const fake = new FakeSpeechSynthesizer();
    const { post, challenge } = launch(fake);
    const { approval } = await challenge();
    const competingCall = readPaidCall({
      provider: "openai", port: "speech-synthesizer", command: "voice",
      entryPoint: "cli", video: "example", generationKey: "a".repeat(64), estimate: 15,
    });
    const spending = composeSpending(project, configuration);
    await spending.reserve.execute(
      [competingCall], { kind: "confirmed", maxCost: competingCall.estimate },
    );
    const before = await spending.costs.execute();
    const response = await post(input, approval);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "budget-exceeded", estimate: 10, remainingBudget: 5 });
    expect(fake.attempts).toBe(0);
    expect(await spending.costs.execute()).toEqual(before);
  }, 15_000);

  it("reports the remaining budget from the in-lock recheck", async () => {
    const fake = new FakeSpeechSynthesizer();
    const { post, challenge, changes } = launch(fake);
    const { approval } = await challenge();
    const path = join(project, "motion.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    changes.addEventListener("voice", () => {
      writeFileSync(path, JSON.stringify({ ...manifest, budget: { usdMicros: 4 } }));
    }, { once: true });
    const response = await post(input, approval);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "budget-exceeded", estimate: 10, remainingBudget: 4, invocationId: expect.any(String),
    });
    expect(fake.attempts).toBe(0);
  });

  it("requires confirmation for an existing WAV even when copying a cached clip for free", async () => {
    await script("Hello", "Hello");
    const fake = new FakeSpeechSynthesizer();
    await composeVoice(fake).run({ ...input, sceneId: "second" }, { project, configuration, confirm: async () => true });
    const wav = oneSecondWav();
    wav[44] ^= 1;
    await writeFile(audioPath, wav);
    const { post, challenge } = launch(fake);
    const request = { ...input, sceneId: "intro", maxCost: 0 };
    const { approval, preview } = await challenge(request);
    expect(preview).toMatchObject({ estimate: 0, replacements: [{ path: "videos/example/audio/narration-intro.wav" }] });
    expect(await readFile(audioPath)).toEqual(wav);
    expect((await post(request, approval)).status).toBe(200);
    expect(await readFile(audioPath)).toEqual(oneSecondWav());
    expect(fake.attempts).toBe(1);
  });

  it("forwards cancellation and releases unsent work after a known charge", async () => {
    await script("Hello", "World");
    const started = Promise.withResolvers<void>();
    const controller = new AbortController();
    const fake = new FakeSpeechSynthesizer(async (request, signal) => {
      const stopped = new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      started.resolve();
      await stopped;
      return fakeSynthesis(request);
    });
    const { post, challenge } = launch(fake, { signal: controller.signal });
    const { approval } = await challenge();
    const execution = post(input, approval);
    await started.promise;
    controller.abort();
    expect(await (await execution).json()).toMatchObject({ code: "cancelled" });
    await expect(readFile(audioPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await composeSpending(project, configuration).costs.execute()).toMatchObject({ total: 5, reserved: 0 });
    expect(fake.attempts).toBe(1);
  });

  it("keeps the first clip and an uncertain claim after a second call fails", async () => {
    await script("Hello", "World");
    const fake = new FakeSpeechSynthesizer((request) => {
      if (request.narration === "World") throw new Error(marker);
      return fakeSynthesis(request);
    });
    const { post, challenge } = launch(fake);
    const { approval } = await challenge();
    const response = await post(input, approval);
    expect(await response.json()).toMatchObject({ code: "provider-outcome-uncertain" });
    expect(await readFile(audioPath)).toEqual(oneSecondWav());
    expect(await composeSpending(project, configuration).costs.execute()).toMatchObject({
      total: 5, reserved: 10, openCalls: [{ status: "uncertain" }],
    });
    expect(fake.attempts).toBe(2);
  });

  it.each(["busy lock", "unavailable storage"])(
    "reports uncertain billing and retries settlement after %s without repeating the provider call", async (failure) => {
      const spending = composeSpending(project, configuration);
      const releaseLock = Promise.withResolvers<void>();
      const ledgerPath = join(project, ".mds/costs.jsonl");
      let heldLock: Promise<unknown> | undefined;
      const fake = new FakeSpeechSynthesizer(async (request) => {
        if (failure === "busy lock") {
          const locked = Promise.withResolvers<void>();
          heldLock = spending.reserve.execute([], { kind: "confirmed" }, undefined, false, async () => {
            locked.resolve();
            await releaseLock.promise;
            return true;
          });
          await locked.promise;
          throw new Error(marker);
        }
        await mkdir(ledgerPath);
        const result = fakeSynthesis(request);
        if (result.kind !== "succeeded") return result;
        return { ...result, usage: { ...result.usage, units: {} } };
      });
      const { post, challenge, events } = launch(fake);
      const { approval } = await challenge();
      const stream = await events();
      try {
        expect(await stream.read()).toBe("event: voice-snapshot\ndata: []");
        expect(await stream.read()).toBe("event: change\ndata: {}");
        const response = await post(input, approval);
        expect(response.status).toBe(502);
        const { code, invocationId } = await response.json();
        expect(code).toBe("provider-outcome-uncertain");
        expect(await stream.read()).toBe(`event: voice\ndata: ${JSON.stringify({ invocationId, phase: "running" })}`);
        expect(await stream.read()).toBe(`event: voice\ndata: ${JSON.stringify({ invocationId, phase: "uncertain" })}`);
      } finally {
        releaseLock.resolve();
        await stream.cancel();
        await heldLock;
        if (failure === "unavailable storage") await rm(ledgerPath, { recursive: true, force: true });
      }
      const settled = await vi.waitFor(async () => {
        const state = await spending.costs.execute();
        expect(state).toMatchObject({ total: 0, reserved: 10, openCalls: [{ status: "uncertain" }] });
        return state;
      }, { timeout: 4_000 });
      await spending.settleUncertain.execute(settled.openCalls[0].callId);
      expect(await spending.costs.execute()).toMatchObject({ reserved: 0, openCalls: [] });
      expect(fake.attempts).toBe(1);
    }, 8_000,
  );

  it("reports a completed invocation on reconnect after the client disconnects its POST", async () => {
    const server = await listenOnLoopback();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const socketClosed = Promise.withResolvers<void>();
    const disconnected = new AbortController();
    const fake = new FakeSpeechSynthesizer(async (request) => {
      started.resolve();
      await finish.promise;
      return fakeSynthesis(request);
    });
    const { app, post, challenge, events, trace } = launch(fake, { server });
    server.route((request) => {
      if (request.headers.has("X-Studio-Approval"))
        request.signal.addEventListener("abort", () => socketClosed.resolve(), { once: true });
      return app.fetch(request);
    });
    try {
      const { approval } = await challenge();
      const closed = expect(post(input, approval, { signal: disconnected.signal })).rejects.toMatchObject({ name: "AbortError" });
      await started.promise;
      disconnected.abort();
      await closed;
      await socketClosed.promise;

      const stream = await events();
      try {
        const running = await stream.read();
        const invocationId = JSON.parse(running?.split("data: ")[1] ?? "")[0].invocationId;
        expect(running).toContain('"phase":"running"');
        expect(await stream.read()).toBe("event: change\ndata: {}");
        finish.resolve();
        expect(await stream.read()).toBe(`event: voice\ndata: ${JSON.stringify({ invocationId, phase: "succeeded" })}`);
        await vi.waitFor(() => expect(trace).toHaveBeenLastCalledWith("voice", "accepted", 200, invocationId));
        const reconnected = await events();
        try {
          expect(await reconnected.read()).toBe(`event: voice-snapshot\ndata: ${JSON.stringify([{ invocationId, phase: "succeeded" }])}`);
        } finally {
          await reconnected.cancel();
        }
      } finally {
        await stream.cancel();
      }
      expect(fake.attempts).toBe(1);
    } finally {
      finish.resolve();
      await server.close();
    }
  });

  it.each(["success", "cached replacement", "partial failure"])(
    "redacts private data from every response, event, and trace for %s", async (scenario) => {
      const narration = "private narration canary";
      const second = "second private narration";
      const fake = new FakeSpeechSynthesizer((request) => {
        if (request.narration === second) throw new Error(`${marker} ${project} ${second}`);
        return { ...fakeSynthesis(request), providerPayload: marker };
      });
      await budget(200);
      await script(narration, scenario === "partial failure" ? second : narration);
      const cached = scenario === "cached replacement";
      const request = cached ? { ...input, sceneId: "intro", maxCost: 0 } : { ...input, maxCost: 200 };
      if (cached) {
        await composeVoice(fake).run({ ...input, maxCost: 200, sceneId: "second" }, { project, configuration, confirm: async () => true });
        await writeFile(audioPath, oneSecondWav());
      }
      const { post, events, trace } = launch(fake);
      const stream = await events();
      try {
        const initial = await stream.read();
        expect(await stream.read()).toBe("event: change\ndata: {}");
        const quote = await (await post({ ...request, estimateOnly: true })).text();
        const confirmation = await (await post(request)).json();
        const { approval, ...confirmationWithoutToken } = confirmation;
        expect(approval).toEqual(expect.any(String));
        expect(confirmationWithoutToken).toMatchObject({ code: "confirmation-required" });
        const response = await post(request, approval);
        const output = await response.text();
        const { invocationId } = JSON.parse(output);
        const phase = scenario === "partial failure" ? "uncertain" : "succeeded";
        const frames = [];
        for (let frame = await stream.read(); frame; frame = await stream.read()) {
          frames.push(frame);
          if (frame.includes(`"phase":"${phase}"`)) break;
        }
        expect(frames.at(-1)).toContain(invocationId);
        expect(response.status).toBe(phase === "uncertain" ? 502 : 200);
        const reconnect = await events();
        try {
          const snapshot = await reconnect.read();
          expect(snapshot).toBe(`event: voice-snapshot\ndata: ${JSON.stringify([{ invocationId, phase }])}`);
          expect(trace).toHaveBeenCalledTimes(3);
          expect(trace).toHaveBeenLastCalledWith("voice", "accepted", response.status, invocationId);
          const surfaces = JSON.stringify([quote, confirmationWithoutToken, output, initial, ...frames, snapshot, trace.mock.calls]);
          for (const secret of [narration, second, launchToken, approval, configuration, marker, fake.voice.voiceId, fake.requestVersion]) {
            expect(surfaces).not.toContain(secret);
          }
        } finally {
          await reconnect.cancel();
        }
      } finally {
        await stream.cancel();
      }
    },
  );

});

describe("Studio voice event limits", () => {
  function launch() {
    const changes = new EventTarget();
    const finish = Promise.withResolvers<void>();
    const app = createStudioApp({
      origin, previewOrigin: "http://127.0.0.1:3101", token: launchToken,
      appDirectory: ".", changes, authenticated: async () => {},
      commands: { voice: {
        inputSchema: z.strictObject({ hold: z.boolean().optional() }),
        description: "Test invocation lifecycle",
        effects: ["write-project-files"],
        async run(input, approval) {
          approval?.started?.();
          if ((input as { hold?: boolean }).hold) await finish.promise;
          return {};
        },
      } },
    });
    return { ...studioRequests(app), changes, finish };
  }

  it("refuses a ninth active invocation and accepts a new one when a slot is freed", async () => {
    const { post, changes, finish } = launch();
    const allStarted = Promise.withResolvers<void>();
    let active = 0;
    changes.addEventListener("voice", () => {
      if (++active === 8) allStarted.resolve();
    });
    const running = Array.from({ length: 8 }, () => post({ hold: true }));
    try {
      await allStarted.promise;
      const rejected = await post({});
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toMatchObject({ code: "conflict", message: "Studio is busy generating narration." });
    } finally {
      finish.resolve();
      await Promise.all(running);
    }
    expect((await post({})).status).toBe(200);
  });

  it("evicts the oldest terminal outcome when the reconnect snapshot exceeds 16", async () => {
    const { post, events } = launch();
    const outcomes = [];
    for (let i = 0; i < 17; i++) {
      const { invocationId } = await (await post({})).json();
      outcomes.push({ invocationId, phase: "succeeded" });
    }
    const stream = await events();
    try {
      expect(await stream.read()).toBe(`event: voice-snapshot\ndata: ${JSON.stringify(outcomes.slice(1))}`);
    } finally {
      await stream.cancel();
    }
  });

  it("disconnects a stalled subscriber when its buffer exceeds 32 invocations", async () => {
    const { post, events } = launch();
    const stalled = await events();
    const withinLimit = await events();
    try {
      for (let i = 0; i < 32; i++) await post({});
      expect(await withinLimit.read()).toBe("event: voice-snapshot\ndata: []");
      expect(await withinLimit.read()).toBe("event: change\ndata: {}");
      expect(await withinLimit.read()).toMatch(/^event: voice\ndata: /);
      await post({});
      const frames = [];
      for (let i = 0; i < 35; i++) {
        const frame = await stalled.read();
        if (frame === undefined) break;
        frames.push(frame);
      }
      expect(frames.length).toBeLessThan(35);
    } finally {
      await stalled.cancel();
      await withinLimit.cancel();
    }
  });
});
