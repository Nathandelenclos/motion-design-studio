import { copyFile, link, lstat, mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { type RequestOptions, request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStudioApp, createPreviewApp } from "./apps.js";
import { commands as cliCommands, composeInit, composeStudio, composeVoice, previewBundler, type GuardedRenderJobRenderer } from "../../catalog/compose.js";
import { studioSettingsCommand } from "../../catalog/studio-settings.js";
import { FakeSpeechSynthesizer } from "../../../test/fixtures/fake-speech-synthesizer.js";
import { writeRenderReceiptFixture } from "../../../test/fixtures/render-receipt.js";
import { PreviewBundles } from "./preview-bundles.js";
import { listenOnLoopback, startStudio } from "./start.js";
import { createStartFile } from "./start-file.js";
import { z } from "zod";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, lstat: vi.fn(actual.lstat) };
});

const studio = "http://127.0.0.1:3100";
const preview = "http://127.0.0.1:3101";
const token = "test-studio-token";
const capability = "test-preview-capability";
const directories: string[] = [];

function loopbackRequest(url: URL | string, options: RequestOptions = {}, body?: string) {
  return new Promise<{ status: number | undefined; headers: Headers; body: string }>(
    (resolve, reject) => {
      const incoming = request(url, options, (response) => {
        const headers = new Headers();
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          headers.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
        }
        response.setEncoding("utf8");
        let text = "";
        response.on("data", (chunk: string) => {
          text += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode, headers, body: text }));
        response.on("error", reject);
      });
      incoming.on("error", reject);
      incoming.end(body);
    },
  );
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe("Studio render start approval", () => {
  const media = "videos/demo/out/demo.mp4";
  const receipt = "videos/demo/render-receipts/demo.mp4.json";
  const original = Buffer.of(0, 13, 10, 4);
  const replacement = Buffer.of(9, 0, 13, 10);
  const issued = 1_000;
  let time: number;
  let project: string;
  let app: ReturnType<typeof launch>;
  let release: () => void;
  let renderer: GuardedRenderJobRenderer;

  function launch() {
    const now = () => time;
    const { commands, renderQueue: queue, renderEvents } = composeStudio(project, project, vi.fn(), undefined, undefined, { renderer, now });
    if (!queue || !renderEvents) throw new Error("Render queue unavailable in fixture.");
    const server = createStudioApp({
      origin: studio, previewOrigin: preview, token, appDirectory: project,
      changes: new EventTarget(), authenticated: async () => {},
      commands: { ...commands, "other-render-command": commands["render-start"] },
      now, renderEvents,
    });
    const headers = { Host: new URL(studio).host, Origin: studio, Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const request = (path: string, input?: unknown, overrides: HeadersInit = headers) =>
      server.request(`${studio}/api/${path}`, input === undefined
        ? { headers: overrides }
        : { method: "POST", headers: overrides, body: JSON.stringify(input) });
    const post = (approval?: string, videoSlug = "demo", commandName = "render-start") =>
      request(`commands/${commandName}`, { videoSlug }, { ...headers, ...(approval && { "X-Studio-Approval": approval }) });
    return { post, queue, request, headers, renderEvents };
  }

  async function write(path: string, contents: string | Buffer = original) {
    await mkdir(dirname(join(project, path)), { recursive: true });
    await writeFile(join(project, path), contents);
  }

  beforeEach(async () => {
    time = issued;
    project = await realpath(await mkdtemp(join(tmpdir(), "mds-render-approval-")));
    directories.push(project);
    await write("videos/demo/video.json", JSON.stringify({
      $schema: "video", title: "Demo", render: { codec: "h264" }, format: { width: 1920, height: 1080 }, fps: 30,
    }));
    const staged = join(project, "worker.mp4");
    const gate = Promise.withResolvers<void>();
    release = gate.resolve;
    renderer = { render: vi.fn(async ({ beginPublication, publish, signal }) => {
      await writeFile(staged, replacement);
      try {
        await gate.promise;
        if (!beginPublication()) throw signal.reason;
        await publish({ path: staged, fingerprint: null, sources: { paths: [], readStartedAt: Date.now() } });
      } finally {
        await rm(staged);
      }
    }) };
    app = launch();
  });

  async function challenge() {
    const response = await app.post();
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body).toMatchObject({ code: "confirmation-required", approval: expect.any(String) });
    return body;
  }

  async function settled(state: "complete" | "failed") {
    release();
    await vi.waitFor(() => expect(app.queue.snapshot().recent[0]?.state).toBe(state));
    await expect(stat(join(project, "worker.mp4"))).rejects.toMatchObject({ code: "ENOENT" });
  }

  it.each([media, receipt])("shows the two target revisions when only %s exists", async (existing) => {
    await write(existing);
    const { preview } = await challenge();
    expect(preview).toEqual({ targets: [media, receipt].map((path) => ({
      path, revision: path === existing ? expect.stringMatching(/^[a-f0-9]{64}$/) : null,
    })) });
    expect(app.queue.snapshot().rendering).toBeNull();
    expect(renderer.render).not.toHaveBeenCalled();
    expect(await readFile(join(project, existing))).toEqual(original);
  });

  it.each(["forged", "expired", "wrong command", "wrong input", "foreign launch"])("refuses approval for %s without queuing a render", async (kind) => {
    await write(media);
    const { approval } = await challenge();
    if (kind === "expired") time = issued + 120_001;
    const request = kind === "foreign launch" ? launch() : app;
    const response = await request.post(
      kind === "forged" ? "forged-token" : approval,
      kind === "wrong input" ? "other" : "demo",
      kind === "wrong command" ? "other-render-command" : "render-start",
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "conflict" });
    expect(request.queue.snapshot()).toEqual({ rendering: null, queued: [], recent: [] });
    expect(renderer.render).not.toHaveBeenCalled();
    expect(await readFile(join(project, media))).toEqual(original);
  });

  it("uses a confirmation only once even when both submissions arrive together", async () => {
    await write(media);
    await write(receipt);
    const { approval } = await challenge();
    const responses = await Promise.all([app.post(approval), app.post(approval)]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(JSON.stringify(app.queue.snapshot())).not.toContain(approval);
    await settled("complete");

    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(await readFile(join(project, media))).toEqual(replacement);
    await expect(stat(join(project, receipt))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await app.post(approval)).status).toBe(409);
  });

  it("refuses an approval that expires during render target preparation", async () => {
    await write(media);
    const prepare = app.queue.prepare.bind(app.queue);
    const { approval } = await challenge();
    time = issued + 119_999;
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    vi.spyOn(app.queue, "prepare").mockImplementationOnce(async (videoSlug) => {
      started.resolve();
      await resume.promise;
      return prepare(videoSlug);
    });

    const pendingResponse = app.post(approval);
    await started.promise;
    time = issued + 120_000;
    resume.resolve();
    const response = await pendingResponse;

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "conflict", message: "Approval expired or changed. Submit again." });
    expect(app.queue.snapshot()).toEqual({ rendering: null, queued: [], recent: [] });
    expect(renderer.render).not.toHaveBeenCalled();
    expect(await readFile(join(project, media))).toEqual(original);
    expect((await app.post(approval)).status).toBe(409);
  });

  it("admits a first export with neither target present", async () => {
    expect((await app.post()).status).toBe(200);
    await settled("complete");
    expect(await readFile(join(project, media))).toEqual(replacement);
  });

  it.each([media, receipt, "both removed", "media directory"])("rejects stale approval after %s changes before admission", async (changed) => {
    await write(media);
    await write(receipt);
    const { approval } = await challenge();
    if (changed === "both removed") {
      await rm(join(project, media));
      await rm(join(project, receipt));
    } else if (changed === "media directory") {
      await rename(dirname(join(project, media)), join(project, "previous-output"));
      await write(media);
    } else await write(changed, replacement);
    const response = await app.post(approval);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "conflict" });
    expect(renderer.render).not.toHaveBeenCalled();
    expect(app.queue.snapshot().rendering).toBeNull();
    if (changed === "both removed") await expect(stat(join(project, media))).rejects.toMatchObject({ code: "ENOENT" });
    else if (changed === "media directory") expect(await readFile(join(project, media))).toEqual(original);
    else expect(await readFile(join(project, changed))).toEqual(replacement);
  });

  it.each([media, receipt])("fails publication when %s changes after admission", async (changed) => {
    await write(media);
    await write(receipt);
    const { approval } = await challenge();
    expect((await app.post(approval)).status).toBe(200);
    await vi.waitFor(() => expect(renderer.render).toHaveBeenCalledTimes(1));
    const concurrent = Buffer.of(1, 2, 3);
    await write(changed, concurrent);
    await settled("failed");

    expect(app.queue.snapshot().recent[0]).toMatchObject({ code: "publication-failed" });
    expect(await readFile(join(project, media))).toEqual(changed === media ? concurrent : original);
    expect(await readFile(join(project, receipt))).toEqual(changed === receipt ? concurrent : original);
  });

  it("rejects traversal before reading targets or queuing a render", async () => {
    expect((await app.post(undefined, "../demo")).status).toBe(400);
    expect(app.queue.snapshot().rendering).toBeNull();
    expect(renderer.render).not.toHaveBeenCalled();
  });

  async function startRender() {
    const start = await app.post();
    expect(start.status).toBe(200);
    const { id } = await start.json();
    await vi.waitFor(() => expect(renderer.render).toHaveBeenCalledOnce(), { interval: 1 });
    return id;
  }

  afterEach(async () => {
    release();
    await app.queue.shutdown();
  });

  it("uses the saved GIF target", async () => {
    const path = "videos/demo/video.json";
    await write(path, (await readFile(join(project, path), "utf8")).replace("h264", "gif"));
    const id = await startRender();

    const snapshot = await (await app.request("commands/render-queue", {})).json();
    expect(snapshot.rendering).toMatchObject({ id, target: "videos/demo/out/demo.gif", state: "rendering" });
  });

  it("makes foreign and unknown jobs indistinguishable when refusing cancellation", async () => {
    const id = await startRender();
    const fresh = launch();

    const foreign = await fresh.request("commands/render-cancel", { id });
    const unknown = await app.request("commands/render-cancel", { id: id.replace(/:1$/, ":2") });
    expect([foreign.status, await foreign.json()]).toEqual([404, await unknown.json()]);
    expect(unknown.status).toBe(404);
    expect(app.queue.snapshot().rendering).toMatchObject({ id, state: "rendering" });
  });

  it("starts each launch with an empty render queue", async () => {
    await startRender();
    const fresh = launch();

    expect(await (await fresh.request("commands/render-queue", {})).json()).toEqual({
      schemaVersion: 1, revision: 0, available: true, queued: [], rendering: null, recent: [],
    });
  });

  it("cancels a job from the current launch and cleans up its files", async () => {
    const id = await startRender();

    expect(await (await app.request("commands/render-cancel", { id })).json()).toEqual({ status: "cancel-requested" });
    release();
    await vi.waitFor(() => expect(app.queue.snapshot().recent[0]?.state).toBe("canceled"));
    expect(await readdir(join(project, "videos/demo"))).toEqual(["video.json"]);
  });

  it.each(["render-start", "render-cancel", "render-queue"])("requires exact Origin, Host and bearer on %s", async (name) => {
    const { Origin: _origin, ...withoutOrigin } = app.headers;
    for (const [headers, status] of [
      [withoutOrigin, 403], [{ ...app.headers, Origin: preview }, 403],
      [{ ...app.headers, Host: "localhost:3100" }, 403], [{ ...app.headers, Authorization: "Bearer foreign" }, 401],
    ] as const) {
      expect((await app.request(`commands/${name}`, {}, headers)).status).toBe(status);
    }
    expect(app.queue.revision).toBe(0);
    expect(renderer.render).not.toHaveBeenCalled();
  });

  it("rejects caller-supplied paths and escaping target links before admission", async () => {
    const outside = await mkdtemp(join(tmpdir(), "mds-outside-"));
    directories.push(outside);
    await symlink(outside, join(project, "videos/demo/out"));
    expect((await app.request("commands/render-start", { videoSlug: "demo", path: outside })).status).toBe(400);
    expect((await app.request("commands/render-queue", { path: outside })).status).toBe(400);
    expect((await app.request("commands/render-cancel", { id: "../demo:1" })).status).toBe(400);
    expect((await app.post()).status).toBe(409);
    expect(app.queue.revision).toBe(0);
    expect(renderer.render).not.toHaveBeenCalled();
    expect(await readdir(outside)).toEqual([]);
  });

  async function readEvent(stream: ReadableStreamDefaultReader<Uint8Array>) {
    return Buffer.from((await stream.read()).value ?? []).toString();
  }

  async function connectToEvents() {
    const stream = (await app.request("events")).body?.getReader();
    if (!stream) throw new Error("Expected event stream.");
    expect(await readEvent(stream)).toContain("event: change");
    return stream;
  }

  function reportProgressBurst() {
    const { reportProgress } = vi.mocked(renderer.render).mock.calls[0][0];
    reportProgress({ phase: "rendering", percentage: 20 });
    reportProgress({ phase: "rendering", percentage: 80 });
  }

  it("refuses an unauthenticated render event subscription", async () => {
    using subscribe = vi.spyOn(app.renderEvents, "subscribe");
    expect((await app.request("events", undefined, { ...app.headers, Authorization: "" })).status).toBe(401);
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("coalesces a burst of progress into the latest render queue event", async () => {
    const stream = await connectToEvents();
    try {
      await startRender();
      reportProgressBurst();
      expect(await readEvent(stream)).toContain('"percentage":80');
    } finally {
      await stream.cancel();
    }
  });

  it("releases each render queue subscription when its connection closes", async () => {
    const subscribe = app.renderEvents.subscribe;
    const unsubscribe = vi.fn();
    using _subscription = vi.spyOn(app.renderEvents, "subscribe").mockImplementation((listener) => {
      const stop = subscribe(listener);
      return () => { stop(); unsubscribe(); };
    });

    await (await connectToEvents()).cancel();
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
    await (await connectToEvents()).cancel();
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(2));
  });

  it("recovers the latest render progress after reconnecting", async () => {
    const initial = await connectToEvents();
    try {
      await startRender();
      reportProgressBurst();
    } finally {
      await initial.cancel();
    }

    const reconnected = await connectToEvents();
    try {
      const response = await app.request("commands/render-queue", {});
      expect(await response.json()).toMatchObject({ schemaVersion: 1, rendering: { progress: { percentage: 80 } } });
    } finally {
      await reconnected.cancel();
    }
  });

  it("delivers completed renders with a project-relative path", async () => {
    await startRender();
    const stream = await connectToEvents();
    try {
      await settled("complete");
      const terminal = await readEvent(stream);
      expect(terminal).toContain("event: render-queue");
      expect(terminal).toContain('"state":"complete"');
      expect(terminal).toContain(`"path":"${media}"`);
      expect(terminal).not.toContain(project);
    } finally {
      await stream.cancel();
    }
  });
});

describe("Studio video status access", () => {
  const name = "studio-video-status";
  const videoSlug = "example";
  const authorization = `Bearer ${token}`;
  const headers = { Host: "127.0.0.1:3100", Authorization: authorization };
  let project: string;
  let bundler: ReturnType<typeof previewBundler>;
  let app: ReturnType<typeof createStudioApp>;

  beforeEach(async () => {
    const temporary = await mkdtemp(join(tmpdir(), "mds-studio-status-"));
    directories.push(temporary);
    project = join(temporary, "project");
    await composeInit({ load: async () => [] }).run({ directory: project, install: false });
    bundler = previewBundler(project, join(temporary, "preview.mjs"), join(temporary, "runtime.mjs"));
    const bundles = new PreviewBundles(temporary, preview, (video, directory) => bundler.build(video, directory));
    const { commands } = composeStudio(project, temporary, bundles.prepare.bind(bundles));
    app = createStudioApp({
      origin: studio, previewOrigin: preview, token, appDirectory: project,
      changes: new EventTarget(), commands, authenticated: async () => {}, trace: async () => {},
    });
  });

  function post(input: unknown, command = name, bearer = authorization) {
    return app.request(`${studio}/api/commands/${command}`, {
      method: "POST",
      headers: { ...headers, Authorization: bearer, "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  }

  it("reports the initial status for a new video, including its silent scenes", async () => {
    const response = await post({ videoSlug });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      videoSlug,
      script: "fresh",
      voice: "fresh",
      music: "fresh",
      review: "missing",
      render: "missing",
      nextStep: "review",
    });
  });

  it("follows the detailed status when a scene's narration changes", async () => {
    const path = join(project, "videos/example/script.json");
    const script = JSON.parse(await readFile(path, "utf8"));
    script.scenes[0].narration = "Original";
    await writeFile(path, JSON.stringify(script));
    const manifestPath = join(project, "motion.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    await writeFile(manifestPath, JSON.stringify({ ...manifest, budget: { usdMicros: 100 } }));
    await composeVoice(new FakeSpeechSynthesizer()).run(
      { videoSlug, maxCost: 100 },
      { project, configuration: dirname(project), confirm: async () => true },
    );
    script.scenes[0].narration = "Revised";
    await writeFile(path, JSON.stringify(script));

    const response = await post({ videoSlug });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ voice: "stale", nextStep: "voice" });
    const details = await cliCommands.status.run({ videoSlug }, { projectRoot: project });
    expect(details.steps).toContainEqual(expect.objectContaining({
      step: "voice", sceneId: "intro", state: "stale", reason: "The scene's narration changed.",
    }));
  });

  it("shows that open frame comments need review", async () => {
    const comment = { videoSlug, startFrame: 0, endFrame: 0, text: "Hold the shot" };
    expect((await post(comment, "comments-add")).status).toBe(200);
    const response = await post({ videoSlug });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ review: "stale", nextStep: "review" });
  });

  it("verifies the selected video's render receipt without changing inputs or outputs", async () => {
    using build = vi.spyOn(bundler, "build").mockResolvedValue(undefined);
    const renderFiles = await writeRenderReceiptFixture(project, videoSlug);
    const paths = [...renderFiles, "videos/example/script.json", "videos/example/video.json"];
    const readInputsAndOutputs = () => Promise.all(paths.map((path) => readFile(join(project, path))));
    const before = await readInputsAndOutputs();
    const entries = (await readdir(project, { recursive: true })).sort();

    const response = await post({ videoSlug });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ videoSlug, render: "fresh" });
    const details = await cliCommands.status.run({ videoSlug }, { projectRoot: project });
    expect(details.steps).toContainEqual(expect.objectContaining({ step: "render", state: "fresh" }));
    expect(await readInputsAndOutputs()).toEqual(before);
    expect((await readdir(project, { recursive: true })).sort()).toEqual(entries);
    expect(build).not.toHaveBeenCalled();
  });

  it("refuses a session without the launch token", async () => {
    const response = await post({ videoSlug }, name, "");
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
  });

  it.each([{ videoSlug: "../example" }, { videoSlug, projectRoot: "/other-project" }])(
    "refuses invalid status input %j",
    async (input) => {
      const response = await post(input);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ code: "invalid-input", message: "Invalid command input." });
    },
  );

  it("returns a safe error for an unknown video", async () => {
    const response = await post({ videoSlug: "absent" });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ code: "not-found", message: "Video not found." });
  });

  it("keeps the detailed CLI status outside the Studio allowlist", async () => {
    const response = await post({ videoSlug }, "status");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ code: "unknown-command", message: "Unknown Studio command." });
  });
});

describe("Studio loopback access", () => {
  it("keeps provider credential canaries out of Studio settings HTTP responses", async () => {
    const root = await mkdtemp(join(tmpdir(), "mds-settings-access-"));
    directories.push(root);
    const project = join(root, "project");
    await composeInit({ load: async () => [] }).run({ directory: project, install: false });
    const canaries = ["alpaca-fixture-sundial", "badger-fixture-lantern"] as const;
    const fragments = canaries.flatMap((canary) => [canary, canary.slice(0, 6), canary.slice(-7)]);
    vi.stubEnv("OPENAI_API_KEY", canaries[0]);
    vi.stubEnv("ELEVENLABS_API_KEY", canaries[1]);
    try {
      using fetchProvider = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
      const preparePreview = vi.fn();
      const { commands } = composeStudio(project, root, preparePreview);
      using start = vi.spyOn(commands["agent-start"], "run");
      const app = createStudioApp({
        origin: studio, previewOrigin: preview, token, appDirectory: project,
        changes: new EventTarget(), commands, authenticated: async () => {},
      });
      const ask = async (input?: unknown, authenticated = true, name = "studio-settings") => {
        const path = input === undefined ? "/api/commands" : `/api/commands/${name}`;
        const response = await app.request(studio + path, {
          method: input === undefined ? "GET" : "POST",
          headers: {
            Host: new URL(studio).host, "Content-Type": "application/json",
            ...(authenticated && { Authorization: `Bearer ${token}` }),
          },
          body: input === undefined ? undefined : JSON.stringify(input),
        });
        const body = await response.text();
        const raw = JSON.stringify([response.status, response.statusText, [...response.headers], body]);
        expect(fragments.some((fragment) => raw.includes(fragment))).toBe(false);
        return { status: response.status, data: body ? JSON.parse(body) : undefined };
      };
      const discovery = await ask();
      expect(discovery.status).toBe(200);
      expect(discovery.data).toContainEqual(expect.objectContaining({ name: "studio-settings", effects: ["read"] }));
      expect(await ask({ scope: "computer" })).toEqual({ status: 200, data: {
        scope: "computer", agent: { status: "missing" }, providers: [
          { id: "openai", configured: true, source: "environment" },
          { id: "elevenlabs", configured: true, source: "environment" },
        ],
      } });
      expect(await ask({ scope: "project" })).toMatchObject({ status: 200, data: { scope: "project" } });
      const executable = join(root, "codex-acp");
      await writeFile(executable, "", { mode: 0o700 });
      await writeFile(join(root, "agent.json"), JSON.stringify({
        adapter: "codex", executable, credentials: ["OPENAI_API_KEY"],
      }));
      expect(await ask({ scope: "computer" })).toMatchObject({ status: 200, data: { agent: {
        status: "configured", executable: "codex-acp", forwardedVariables: ["OPENAI_API_KEY"],
      } } });
      for (const input of [{ scope: canaries[0] }, { scope: "project", key: canaries[1] }]) {
        expect(await ask(input)).toEqual({ status: 400, data: { code: "invalid-input", message: "Invalid command input." } });
      }
      expect(await ask({}, true, "unknown-settings")).toEqual({
        status: 404, data: { code: "unknown-command", message: "Unknown Studio command." },
      });
      const invalid = studioSettingsCommand({
        readAgent: async () => ({ status: "missing", [canaries[0]]: true, [canaries[1]]: true }),
        providerPresence: () => ({ openai: true, elevenlabs: true }),
        readThemeFile: async () => null,
      });
      using settings = vi.spyOn(commands["studio-settings"], "run").mockImplementationOnce(invalid.run);
      expect(await ask({ scope: "computer" })).toEqual({
        status: 500, data: { code: "internal", message: "Studio could not complete the command." },
      });
      expect(settings).toHaveBeenCalledOnce();
      await writeFile(join(root, "agent.json"), JSON.stringify({ adapter: "codex", executable: canaries[0] }));
      await writeFile(join(project, "theme", "sounds.json"), JSON.stringify({ [canaries[1]]: true }));
      expect(await ask({ scope: "computer" })).toMatchObject({ status: 200, data: { agent: { status: "invalid" } } });
      expect(await ask({ scope: "project" })).toEqual({ status: 200, data: { scope: "project", theme: { status: "invalid" } } });
      expect((await ask({ scope: "computer" }, false)).status).toBe(401);
      vi.stubEnv("OPENAI_API_KEY", undefined);
      vi.stubEnv("ELEVENLABS_API_KEY", "");
      expect(await ask({ scope: "computer" })).toMatchObject({ status: 200, data: { providers: [
        { id: "openai", configured: false, source: null },
        { id: "elevenlabs", configured: false, source: null },
      ] } });
      expect(fetchProvider).not.toHaveBeenCalled();
      expect(preparePreview).not.toHaveBeenCalled();
      expect(start).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("allows same-origin fonts in the Studio document and serves WOFF2 assets", async () => {
    const appDirectory = await mkdtemp(join(tmpdir(), "mds-studio-fonts-"));
    directories.push(appDirectory);
    await writeFile(join(appDirectory, "index.html"), "<!doctype html><title>Studio</title>");
    await mkdir(join(appDirectory, "assets"));
    const app = createStudioApp({
      origin: studio,
      previewOrigin: preview,
      token,
      appDirectory,
      changes: new EventTarget(),
      commands: {},
      authenticated: async () => {},
    });
    const headers = { host: new URL(studio).host };

    const document = await app.request(studio, { headers });
    expect(document.status).toBe(200);
    expect(document.headers.get("content-security-policy")?.split("; "))
      .toContain("font-src 'self'");
    await document.text();
    for (const font of ["Geist-Variable.woff2", "GeistMono-Variable.woff2"]) {
      const source = new URL(`../app/fonts/${font}`, import.meta.url);
      await copyFile(source, join(appDirectory, "assets", font));

      const asset = await app.request(`${studio}/assets/${font}`, { headers });
      expect(asset.status).toBe(200);
      expect(asset.headers.get("content-type")).toBe("font/woff2");
      expect(Buffer.from(await asset.arrayBuffer())).toEqual(await readFile(source));
    }
  });

  it("waits for an in-flight handler after closing its socket", async () => {
    const listener = await listenOnLoopback();
    const started = Promise.withResolvers<void>();
    const finishWrite = Promise.withResolvers<void>();
    listener.route(async () => {
      started.resolve();
      await finishWrite.promise;
      return new Response(null, { status: 204 });
    });

    const request = loopbackRequest(listener.origin, { method: "POST" }).catch(() => undefined);
    await started.promise;
    let closed = false;
    const closing = listener.close().then(() => { closed = true; });
    try {
      await request;
      await setImmediate();
      expect(closed).toBe(false);
    } finally {
      finishWrite.resolve();
      await closing;
    }
  });

  it("authenticates command discovery and dispatch through the same allowlist", async () => {
    const run = vi.fn(async () => ({ appearance: "dark" }));
    const authenticated = vi.fn(async () => {});
    const trace = vi.fn(async () => {});
    const app = createStudioApp({
      origin: studio,
      previewOrigin: preview,
      token,
      authenticated,
      trace,
      appDirectory: "/missing",
      changes: new EventTarget(),
      commands: {
        appearance: {
          inputSchema: z.strictObject({}),
          description: "Save appearance",
          effects: [],
          run,
        },
      },
    });
    const authorization = `Bearer ${token}`;
    const fetch = (path: string, headers: HeadersInit, body?: string) =>
      app.request(studio + path, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body,
      });
    expect((await fetch("/api/commands", { host: "localhost:3100", authorization })).status).toBe(
      403,
    );
    expect((await fetch("/api/commands", { host: "127.0.0.1:3100" })).status).toBe(401);
    expect(
      (
        await fetch("/api/commands", {
          host: "127.0.0.1:3100",
          authorization,
          origin: preview,
        })
      ).status,
    ).toBe(403);
    const headers = { host: "127.0.0.1:3100", authorization };
    const catalog = await fetch("/api/commands", headers);
    expect(await catalog.json()).toMatchObject([{ name: "appearance" }]);
    expect(catalog.headers.get("access-control-allow-origin")).toBeNull();
    expect((await fetch("/api/commands/appearance", headers, "{}")).status).toBe(415);
    const json = { ...headers, "content-type": "application/json" };
    expect((await fetch("/api/commands/render", json, "{}")).status).toBe(404);
    expect((await fetch("/api/commands/appearance", json, '{"appearance":"dark"}')).status).toBe(
      400,
    );
    expect(run).not.toHaveBeenCalled();
    expect(await (await fetch("/api/commands/appearance", json, "{}")).json()).toEqual({
      appearance: "dark",
    });
    expect(run).toHaveBeenCalledExactlyOnceWith({});
    expect(authenticated).toHaveBeenCalled();
    expect(trace).toHaveBeenCalledWith("unknown-command", "refused", 404);
    expect(trace).toHaveBeenCalledWith("appearance", "accepted", 200);
  });

  it("discovers and reads the budget only for the authenticated Studio project", async () => {
    const root = await mkdtemp(join(tmpdir(), "mds-budget-access-"));
    directories.push(root);
    const project = join(root, "project");
    await mkdir(project);
    const manifest = join(project, "motion.json");
    await writeFile(manifest, '{"budget":{"usdMicros":1250000}}');
    const { commands } = composeStudio(project, join(root, "config"), vi.fn());
    const app = createStudioApp({
      origin: studio, previewOrigin: preview, token, appDirectory: project,
      changes: new EventTarget(), commands, authenticated: async () => {},
    });
    const host = { Host: "127.0.0.1:3100" };
    const headers = { ...host, Authorization: `Bearer ${token}` };
    const catalogUrl = `${studio}/api/commands`;
    const readBudget = (value: object, authorization: Record<string, string> = headers) =>
      app.request(`${catalogUrl}/studio-budget`, {
        method: "POST",
        headers: { ...authorization, "Content-Type": "application/json" },
        body: JSON.stringify(value),
      });

    expect((await app.request(catalogUrl, { headers: host })).status).toBe(401);
    expect((await readBudget({}, host)).status).toBe(401);
    const catalog = await app.request(catalogUrl, { headers });
    expect(await catalog.json()).toContainEqual(expect.objectContaining({ name: "studio-budget", effects: ["read"] }));
    expect((await readBudget({ project: join(root, "other") })).status).toBe(400);
    const response = await readBudget({});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ spent: 0, budget: 1_250_000, currency: "USD" });

    await writeFile(manifest, '{"budget":{"usdMicros":"private"}}');
    const malformed = await readBudget({});
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({
      code: "invalid-input",
      message: "Set a valid project budget in motion.json.",
    });

    await rm(manifest);
    const missing = await readBudget({});
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      code: "not-found",
      message: "No motion.json in the project directory.",
    });
  });

  it("binds a one-use overwrite approval to the request and current revision", async () => {
    const project = await mkdtemp(join(tmpdir(), "mds-comments-approval-"));
    directories.push(project);
    await mkdir(join(project, "videos", "example"), { recursive: true });
    await writeFile(join(project, "videos", "example", "video.json"), "{}");
    const { commands } = composeStudio(project, project, vi.fn());
    const trace = vi.fn(async () => {});
    const app = createStudioApp({
      origin: studio, previewOrigin: preview, token, appDirectory: project,
      changes: new EventTarget(), commands, authenticated: async () => {}, trace,
    });
    const body = { videoSlug: "example", startFrame: 0, endFrame: 0, text: "First" };
    const post = (text: string, approval?: string) =>
      app.request(`${studio}/api/commands/comments-add`, {
        method: "POST",
        headers: {
          Host: "127.0.0.1:3100",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(approval && { "X-Studio-Approval": approval }),
        },
        body: JSON.stringify({ ...body, text }),
      });
    await expect(commands["comments-add"].prepare?.(body)).resolves.toEqual({
      path: "videos/example/comments.json", currentRevision: null,
    });
    expect((await post("First")).status).toBe(200);
    const denied = await post("Second");
    expect(denied.status).toBe(409);
    expect(trace).toHaveBeenLastCalledWith("comments-add", "refused", 409);
    const challenge = await denied.json();
    expect(challenge.message).toMatch(/videos\/example\/comments\.json at revision [a-f0-9]{64}/);
    expect((await post("Different", challenge.approval)).status).toBe(409);
    expect((await post("Second", challenge.approval)).status).toBe(409);
    const approved = await (await post("Second")).json();
    const competing = await (await post("Meanwhile")).json();
    expect((await post("Meanwhile", competing.approval)).status).toBe(200);
    expect((await post("Second", approved.approval)).status).toBe(409);
    const latest = await (await post("Second")).json();
    expect((await post("Second", latest.approval)).status).toBe(200);
    expect((await post("Second", latest.approval)).status).toBe(409);
    const saved = await commands.comments.run({ videoSlug: "example" });
    expect(saved.comments.map(({ text }) => text)).toEqual(["First", "Meanwhile", "Second"]);
  });

  it("binds script approval to the exact edit and consumes it once", async () => {
    const project = await mkdtemp(join(tmpdir(), "mds-script-approval-"));
    directories.push(project);
    await mkdir(join(project, "videos", "demo"), { recursive: true });
    const path = join(project, "videos", "demo", "script.json");
    const original = JSON.stringify({ $schema: "script", scenes: [
      { id: "intro", narration: "Before", intent: "", targetDurationSeconds: 1, visualNotes: "" },
    ] });
    await writeFile(path, original);
    const { commands } = composeStudio(project, project, vi.fn());
    const { revision } = await commands["studio-script"].run({ videoSlug: "demo" });
    const app = createStudioApp({
      origin: studio, previewOrigin: preview, token, commands, appDirectory: project,
      changes: new EventTarget(), authenticated: async () => {},
    });
    const input = {
      videoSlug: "demo", sceneId: "intro", expectedRevision: revision, narration: "After", intent: "",
    };
    const write = (value: unknown = input, approval?: string) =>
      app.request(`${studio}/api/commands/script-write`, {
        method: "POST",
        headers: {
          Host: "127.0.0.1:3100", Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...(approval && { "X-Studio-Approval": approval }),
        },
        body: JSON.stringify(value),
      });

    expect((await write({ ...input, expectedRevision: undefined })).status).toBe(400);
    expect((await write({ videoSlug: "demo", expectedRevision: revision, data: JSON.parse(original) })).status).toBe(400);
    const oversizedRead = await app.request(`${studio}/api/commands/studio-script`, {
      method: "POST",
      headers: {
        Host: "127.0.0.1:3100", Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ videoSlug: "x".repeat(4096) }),
    });
    expect(oversizedRead.status).toBe(413);
    const prepare = await write();
    expect(prepare.status).toBe(409);
    const confirmation = await prepare.json();
    expect(confirmation).toMatchObject({
      code: "confirmation-required", message: `Replace videos/demo/script.json at revision ${revision}?`,
    });
    expect(await readFile(path, "utf8")).toBe(original);
    expect((await write({ ...input, narration: "Different" }, confirmation.approval)).status).toBe(409);
    expect((await write(input, confirmation.approval)).status).toBe(409);

    const { approval } = await (await write()).json();
    await writeFile(path, `${original}\n`);
    expect((await write(input, approval)).status).toBe(409);
    expect(await readFile(path, "utf8")).toBe(`${original}\n`);

    await writeFile(path, original);
    const expired = await (await write()).json();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_001);
    try {
      expect((await write(input, expired.approval)).status).toBe(409);
      expect(await readFile(path, "utf8")).toBe(original);
    } finally {
      clock.mockRestore();
    }
    const ready = await (await write()).json();
    expect((await write(input, ready.approval)).status).toBe(200);
    expect(await readFile(path, "utf8")).toBe(original.replace("Before", "After"));
    expect((await write(input, ready.approval)).status).toBe(409);
  });

  it("blocks embedding the Studio document and binds the real listener to IPv4 loopback", async () => {
    const directory = await mkdtemp(join(tmpdir(), "mds-loopback-"));
    directories.push(directory);
    await writeFile(join(directory, "index.html"), "<title>Studio</title>");
    const listener = await listenOnLoopback();
    try {
      expect(listener.address).toBe("127.0.0.1");
      listener.route(
        createStudioApp({
          origin: listener.origin,
          previewOrigin: preview,
          token,
          appDirectory: directory,
          changes: new EventTarget(),
          commands: {},
          authenticated: async () => {},
        }).fetch,
      );
      const response = await loopbackRequest(listener.origin);
      expect(response.body).toContain("<title>Studio</title>");
      const policy = response.headers.get("content-security-policy");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).toContain("form-action 'none'");
    } finally {
      await listener.close();
    }
  });

  it("records the command decision without preserving a token or request fields", async () => {
    const project = await mkdtemp(join(tmpdir(), "mds-audit-"));
    directories.push(project);
    const { record } = composeStudio(project, project, vi.fn());
    const app = createStudioApp({
      origin: studio,
      previewOrigin: preview,
      token,
      appDirectory: project,
      changes: new EventTarget(),
      commands: {
        appearance: {
          inputSchema: z.strictObject({ appearance: z.literal("light") }),
          description: "Save appearance",
          effects: [],
          run: async () => ({ appearance: "light" }),
        },
      },
      authenticated: async () => {},
      trace: (command, decision, outcome) =>
        record({ invocation: "fixture", command, decision, outcome }),
    });
    const response = await app.request(`${studio}/api/commands/appearance`, {
      method: "POST",
      headers: {
        Host: "127.0.0.1:3100",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ appearance: "light" }),
    });
    expect(response.status).toBe(200);
    const trace = await readFile(join(project, ".mds", "studio-commands.jsonl"), "utf8");
    expect(JSON.parse(trace)).toEqual({
      time: expect.any(String),
      entryPoint: "studio",
      invocation: "fixture",
      command: "appearance",
      decision: "accepted",
      outcome: 200,
    });
    expect(trace).not.toContain(token);
    expect(trace).not.toContain("light");
  });

  it("removes the real launch file only after an authenticated request", async () => {
    const project = await mkdtemp(join(tmpdir(), "mds-launch-"));
    directories.push(project);
    await writeFile(join(project, "motion.json"), "{}");
    const session = await startStudio(project, project);
    try {
      const file = await readFile(session.startFile, "utf8");
      const launch = /url=([^"]+)/.exec(file)?.[1];
      if (!launch) throw new Error("Missing Studio launch URL");
      const bearer = new URL(launch).hash.slice(1);
      const catalog = new URL("/api/commands", session.origin);
      expect((await loopbackRequest(catalog)).status).toBe(401);
      expect((await stat(session.startFile)).mode & 0o777).toBe(0o600);
      const response = await loopbackRequest(catalog, {
        headers: { Authorization: `Bearer ${bearer}` },
      });
      expect(response.status).toBe(200);
      const commands: { name: string }[] = JSON.parse(response.body);
      expect(commands.map(({ name }) => name).sort()).toEqual([
        "agent-message",
        "agent-permission",
        "agent-start",
        "agent-stop",
        "appearance",
        "comments",
        "comments-add",
        "comments-resolve",
        "render-cancel",
        "render-queue",
        "render-start",
        "script-write",
        "studio-budget",
        "studio-preview",
        "studio-project",
        "studio-script",
        "studio-settings",
        "studio-undo",
        "studio-undo-state",
        "studio-video-status",
        "voice",
      ]);
      const send = (name: string, input: unknown) =>
        loopbackRequest(new URL(`/api/commands/${name}`, session.origin), {
          method: "POST",
          headers: { Origin: session.origin, Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        }, JSON.stringify(input));
      vi.mocked(lstat).mockClear();
      const unavailable = await send("render-start", { videoSlug: "demo" });
      expect(unavailable.status).toBe(409);
      expect(JSON.parse(unavailable.body)).toEqual({ code: "conflict", message: "Studio rendering is unavailable." });
      expect(lstat).not.toHaveBeenCalled();
      expect(await readdir(project)).toEqual(["motion.json"]);
      expect(JSON.parse((await send("render-queue", {})).body)).toEqual({
        schemaVersion: 1, revision: 0, available: false, queued: [], rendering: null, recent: [],
      });
      const render = await loopbackRequest(
        new URL("/api/commands/render", session.origin),
        {
          method: "POST",
          headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        },
        "{}",
      );
      expect(render.status).toBe(404);
      await expect(stat(session.startFile)).rejects.toMatchObject({ code: "ENOENT" });
      expect(
        (await loopbackRequest(catalog, { headers: { Authorization: `Bearer ${bearer}` } })).status,
      ).toBe(200);
    } finally {
      await session.close();
    }
  });

  it("cancels the launch's active job and waits for worker cleanup during shutdown", async () => {
    const project = await realpath(await mkdtemp(join(tmpdir(), "mds-render-shutdown-")));
    directories.push(project);
    await writeFile(join(project, "motion.json"), "{}");
    await mkdir(join(project, "videos/demo"), { recursive: true });
    await writeFile(join(project, "videos/demo/video.json"), JSON.stringify({
      $schema: "video", title: "Demo", render: { codec: "h264" }, format: { width: 1920, height: 1080 }, fps: 30,
    }));
    const cleanup = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<AbortSignal>();
    const { close, origin, startFile } = await startStudio(project, project, {
      async render({ signal, projectDirectory }) {
        expect(projectDirectory).toBe(project);
        entered.resolve(signal);
        await cleanup.promise;
        signal.throwIfAborted();
      },
    });
    try {
      const url = /url=([^"]+)/.exec(await readFile(startFile, "utf8"))?.[1];
      if (!url) throw new Error("Missing Studio launch URL");
      const response = await loopbackRequest(`${origin}/api/commands/render-start`, {
        method: "POST",
        headers: { Origin: origin, Authorization: `Bearer ${new URL(url).hash.slice(1)}`, "Content-Type": "application/json" },
      }, '{"videoSlug":"demo"}');
      expect(response.status).toBe(200);
      const signal = await entered.promise;
      const closed = vi.fn();
      const closing = close().then(closed);
      expect(signal.aborted).toBe(true);
      await setImmediate();
      expect(closed).not.toHaveBeenCalled();
      cleanup.resolve();
      await closing;
    } finally {
      cleanup.resolve();
      await close();
    }
  });

  it("serves only capable preview files in the chosen origin with restrictive headers", async () => {
    const project = await mkdtemp(join(tmpdir(), "mds-access-"));
    directories.push(project);
    await mkdir(join(project, "assets"));
    await mkdir(join(project, "bundle"));
    await writeFile(join(project, "bundle", "entry.js"), "export {};");
    await writeFile(join(project, "assets", "asset.txt"), "asset");
    await writeFile(join(project, "private.txt"), "private");
    await symlink(join(project, "private.txt"), join(project, "assets", "outside.txt"));
    const app = createPreviewApp({
      origin: preview,
      studioOrigin: studio,
      capability,
      project,
      bundle: (id) => (id === "1" ? join(project, "bundle") : undefined),
    });
    const fetch = (path: string, host = "127.0.0.1:3101") =>
      app.request(preview + path, { headers: { host } });
    expect((await fetch(`/${capability}/bundle/1/entry.js`, "localhost:3101")).status).toBe(403);
    expect((await fetch("/bundle/1/entry.js")).status).toBe(404);
    expect((await fetch(`/${capability}/assets/outside.txt`)).status).toBe(404);
    expect((await fetch(`/${capability}/private.txt`)).status).toBe(404);
    expect((await fetch(`/${capability}/api/commands`)).status).toBe(404);
    expect(await (await fetch(`/${capability}/assets/asset.txt`)).text()).toBe("asset");
    const page = await fetch(`/${capability}/bundle/1/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain(`frame-ancestors ${studio}`);
    expect(page.headers.get("content-security-policy")).not.toContain("unsafe-inline");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    const script = await fetch(`/${capability}/bundle/1/entry.js`);
    expect(script.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(script.headers.get("cache-control")).toBe("no-store");
  });

  it("creates an owner-only launch file that can be removed repeatedly", async () => {
    const start = await createStartFile(studio, token);
    try {
      expect((await stat(start.path)).mode & 0o777).toBe(0o600);
      expect(await readFile(start.path, "utf8")).toContain(`${studio}/#${token}`);
    } finally {
      await start.remove();
    }
    await start.remove();
    await expect(stat(start.path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("serves regular sound effects and refuses symbolic and hard links", async () => {
    const root = await mkdtemp(join(tmpdir(), "mds-preview-sfx-"));
    directories.push(root);
    const project = join(root, "project");
    const sounds = join(project, "library", "sfx");
    await mkdir(sounds, { recursive: true });
    const outside = join(root, "outside.wav");
    await writeFile(outside, "private fixture");
    await writeFile(join(sounds, "local.wav"), "audio fixture");
    await symlink(outside, join(sounds, "symlink.wav"));
    await link(outside, join(sounds, "hardlink.wav"));
    const app = createPreviewApp({ origin: preview, studioOrigin: studio, capability, project, bundle: () => undefined });
    const fetch = (name: string, collection = "sfx") => app.request(`${preview}/${capability}/library/${collection}/${name}`, {
      headers: { host: "127.0.0.1:3101" },
    });
    expect(await (await fetch("local.wav")).text()).toBe("audio fixture");
    expect((await fetch("symlink.wav")).status).toBe(404);
    expect((await fetch("hardlink.wav")).status).toBe(404);
    expect((await fetch("hardlink.wav", "SFX")).status).toBe(404);
  });
});
