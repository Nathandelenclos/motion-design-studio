import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeInit, composeMcpCatalog, composeSpending, composeStudio, composeVoice, readPaidCall } from "../../catalog/compose.js";
import { FakeSpeechSynthesizer, fakeSynthesis, oneSecondWav } from "../../../test/fixtures/fake-speech-synthesizer.js";
import { createStudioApp } from "./apps.js";

const origin = "http://127.0.0.1:3100";
const headers = { Host: new URL(origin).host, Origin: origin, "Content-Type": "application/json" };
const input = { videoSlug: "example", maxCost: 20 };
const marker = "fake-provider-credential-canary";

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

  afterEach(() => rm(configuration, { recursive: true, force: true }));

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

  function launch(fake: FakeSpeechSynthesizer, token = "voice-launch") {
    const { commands } = composeStudio(project, configuration, vi.fn(), undefined, composeVoice(fake));
    const trace = vi.fn();
    const app = createStudioApp({
      origin, previewOrigin: "http://127.0.0.1:3101", token, commands, appDirectory: project,
      changes: new EventTarget(), authenticated: async () => {}, trace,
    });
    function post(body: unknown = input, approval?: string, init?: RequestInit) {
      return app.request(`${origin}/api/commands/voice`, {
        method: "POST",
        headers: { ...headers, Authorization: `Bearer ${token}`, ...(approval && { "X-Studio-Approval": approval }) },
        body: JSON.stringify(body),
        ...init,
      });
    }
    async function challenge(body: unknown = input) {
      const response = await post(body);
      expect(response.status).toBe(409);
      const data = await response.json();
      expect(data).toMatchObject({ code: "confirmation-required", approval: expect.any(String) });
      return data;
    }
    async function events() {
      const response = await app.request(`${origin}/api/events?voice=1`, {
        headers: { Host: headers.Host, Authorization: `Bearer ${token}` },
      });
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Missing voice stream.");
      return reader;
    }
    return { post, challenge, events, trace };
  }

  it("quotes a shared generation once without creating files, claims, or contacting the provider", async () => {
    await script("Hello", "Hello");
    const fake = new FakeSpeechSynthesizer();
    const { post, challenge } = launch(fake);
    const before = (await readdir(project, { recursive: true })).sort();
    expect(await (await post({ ...input, estimateOnly: true })).json()).toMatchObject({
      estimate: 10, remainingBudget: 20, provider: "openai", scenes: ["intro", "second"], replacements: [],
    });
    expect((await challenge()).preview).toMatchObject({ estimate: 10, maxCost: 20, remainingBudget: 20 });
    expect((await readdir(project, { recursive: true })).sort()).toEqual(before);
    expect(fake.attempts).toBe(0);
    expect(composeMcpCatalog(project).tools.map(({ name }) => name)).not.toContain("voice");
  });

  it("blocks execution when there is no configured budget", async () => {
    await budget();
    const fake = new FakeSpeechSynthesizer();
    const { post } = launch(fake);
    expect(await (await post({ ...input, estimateOnly: true })).json()).toMatchObject({
      canExecute: false, remainingBudget: null,
    });
    expect(await (await post()).json()).toMatchObject({ code: "budget-exceeded" });
    expect(fake.attempts).toBe(0);
  });

  it("consumes approval once under concurrent reuse and settles the reported cost", async () => {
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
    expect(await composeSpending(project, configuration).costs.execute()).toMatchObject({ total: 5, reserved: 0 });
  });

  it.each(["ceiling", "script", "sidecar", "launch", "expiry", "budget", "origin"])(
    "refuses a changed %s without contacting the provider", async (change) => {
      const fake = new FakeSpeechSynthesizer();
      const session = launch(fake);
      const { approval } = await session.challenge();
      if (change === "script") await writeFile(scriptPath, `\n${await readFile(scriptPath, "utf8")}`);
      if (change === "sidecar") await writeFile(audioPath.replace(/\.wav$/, ".json"), "{}");
      if (change === "budget") {
        const competingCall = readPaidCall({
          provider: "openai", port: "speech-synthesizer", command: "voice",
          entryPoint: "cli", video: "example", generationKey: "a".repeat(64), estimate: 15,
        });
        await composeSpending(project, configuration).reserve.execute(
          [competingCall], { kind: "confirmed", maxCost: competingCall.estimate },
        );
      }
      const other = change === "launch" ? launch(fake, "other-launch") : session;
      const clock = change === "expiry" ? vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_001) : undefined;
      try {
        const response = await other.post(
          change === "ceiling" ? { ...input, maxCost: 19 } : input,
          approval,
          change === "origin" ? { headers: { ...headers, Origin: "null", Authorization: "Bearer voice-launch" } } : undefined,
        );
        expect(response.status).toBe(change === "origin" ? 403 : 409);
        if (change === "budget") expect(await response.json()).toMatchObject({ code: "budget-exceeded" });
      } finally {
        clock?.mockRestore();
      }
      expect(fake.attempts).toBe(0);
    },
  );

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
    const { post, challenge } = launch(fake);
    const { approval } = await challenge();
    const execution = post(input, approval, { signal: controller.signal });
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
    const { post, challenge, events, trace } = launch(fake);
    const { approval } = await challenge();
    const response = await post(input, approval);
    const text = await response.text();
    const { invocationId } = JSON.parse(text);
    expect(invocationId).toEqual(expect.any(String));
    const stream = await events();
    try {
      const snapshot = new TextDecoder().decode((await stream.read()).value);
      expect(snapshot).toContain("event: voice-snapshot");
      expect(snapshot).toContain(invocationId);
      expect(snapshot).toContain('"phase":"uncertain"');
      expect(snapshot).not.toContain(marker);
      expect(snapshot).not.toContain(approval);
      expect(snapshot).not.toContain(project);
    } finally {
      await stream.cancel();
    }
    expect(text).toContain("provider-outcome-uncertain");
    expect(text).not.toContain(marker);
    expect(text).not.toContain(project);
    expect(trace).toHaveBeenLastCalledWith("voice", "accepted", 502, invocationId);
    expect(JSON.stringify(trace.mock.calls)).not.toContain(marker);
    expect(await readFile(audioPath)).toEqual(oneSecondWav());
    expect(await composeSpending(project, configuration).costs.execute()).toMatchObject({
      total: 5, reserved: 10, openCalls: [{ status: "uncertain" }],
    });
    expect(fake.attempts).toBe(2);
  });
});
