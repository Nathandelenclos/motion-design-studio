import { mkdtemp, mkdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPreviewMessage, receiveMessage, studioMessage } from "../studio/protocol.js";
import { studioAgentReads } from "../mcp/project-scope.js";
import { commands as cliCommands, composeInit, composeMcpCatalog, composeRenderJobQueue, composeSpending, composeStudio, readPaidCall } from "./compose.js";

const temporary: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of temporary.splice(0)) await rm(root, { force: true, recursive: true });
});

describe("Studio project commands", () => {
  it("projects validated Settings configuration through a Studio-only read", async () => {
    vi.stubEnv("OPENAI_API_KEY", undefined);
    vi.stubEnv("ELEVENLABS_API_KEY", undefined);
    const root = await mkdtemp(join(tmpdir(), "mds-settings-"));
    temporary.push(root);
    const project = join(root, "project");
    const theme = join(project, "theme");
    await composeInit({ load: async () => [] }).run({ directory: project, install: false });
    const { commands } = composeStudio(project, root, vi.fn());
    const settings = commands["studio-settings"];
    expect(cliCommands).not.toHaveProperty("studio-settings");
    expect(composeMcpCatalog(project).tools.map(({ name }) => name)).not.toContain("studio-settings");

    const agent = join(root, "agent.json");
    const executable = join(root, "codex-acp");
    await writeFile(executable, "", { mode: 0o700 });
    const config = { adapter: "codex", executable, credentials: ["OPENAI_API_KEY"] };
    await writeFile(agent, JSON.stringify(config));
    const computer = await settings.run({ scope: "computer" });
    expect(computer.scope === "computer" && computer.agent).toEqual({
      status: "configured", adapter: "codex", executable: "codex-acp",
      forwardedVariables: ["OPENAI_API_KEY"], mcpCommands: ["script", "status", "costs"],
    });
    const allowlist = join(root, "mcp.json");
    await writeFile(allowlist, '["costs"]');
    await writeFile(agent, JSON.stringify({ ...config, mcpAllowlist: allowlist }));
    await expect(settings.run({ scope: "computer" })).resolves.toMatchObject({ agent: { mcpCommands: ["costs"] } });
    for (const invalid of [{ ...config, executable: join(root, "unexpected") }, { ...config, credentials: ["PRIVATE"] }, { ...config, mcpAllowlist: allowlist }]) {
      await writeFile(allowlist, '["render"]');
      await writeFile(agent, JSON.stringify(invalid));
      await expect(settings.run({ scope: "computer" })).resolves.toMatchObject({ agent: { status: "invalid" } });
    }

    const tokensPath = join(theme, "tokens.json");
    const tokens = JSON.parse(await readFile(tokensPath, "utf8"));
    const sounds = join(theme, "sounds.json");
    await writeFile(sounds, JSON.stringify({ sounds: { signal: { prompt: "Appearance-only fixture" } } }));
    await expect(settings.run({ scope: "project" })).resolves.toEqual({ scope: "project", theme: {
      status: "configured", background: tokens.color.background.$value.hex, text: tokens.color.text.$value.hex, soundCount: 1,
    } });
    await writeFile(sounds, '{"sounds":"invalid"}');
    await expect(settings.run({ scope: "project" })).resolves.toEqual({ scope: "project", theme: { status: "invalid" } });
    await rm(sounds);
    await expect(settings.run({ scope: "project" })).resolves.toEqual({ scope: "project", theme: { status: "missing" } });
    await symlink(allowlist, sounds);
    await expect(settings.run({ scope: "project" })).resolves.toEqual({ scope: "project", theme: { status: "invalid" } });
  });

  it.each([
    { budget: null, spent: 0 },
    { budget: 0, spent: 0 },
    { budget: 1_000_000, spent: 200_000 },
    { budget: 200_000, spent: 200_000 },
  ])("returns exactly the Studio budget amounts for $spent of $budget", async ({ budget, spent }) => {
    const root = await mkdtemp(join(tmpdir(), "mds-studio-budget-"));
    temporary.push(root);
    const project = join(root, "project");
    const configuration = join(root, "config");
    await mkdir(project);
    await writeFile(join(project, "motion.json"), JSON.stringify(
      budget === null ? {} : { budget: { usdMicros: budget } },
    ));
    if (spent > 0) {
      const spending = composeSpending(project, configuration);
      const call = readPaidCall({
        provider: "openai", port: "speech-synthesizer", command: "voice",
        entryPoint: "cli", video: "demo", generationKey: "a".repeat(64), estimate: spent,
      });
      const [permit] = await spending.reserve.execute([call], { kind: "confirmed", maxCost: call.estimate });
      await permit.consume();
      await spending.settle.execute(permit.callId, "succeeded");
    }

    const { commands } = composeStudio(project, configuration, vi.fn());
    const summary = commands["studio-budget"];
    expect(summary.effects).toEqual(["read"]);
    await expect(summary.run({})).resolves.toEqual({ spent, budget, currency: "USD" });
    expect(summary.outputSchema.safeParse({ spent, budget, currency: "USD", provider: "openai" }).success).toBe(false);
    expect(commands).not.toHaveProperty("costs");
    expect(cliCommands).not.toHaveProperty("studio-budget");
    const mcpNames = composeMcpCatalog(project).tools.map(({ name }) => name);
    expect(mcpNames).toContain("costs");
    expect(mcpNames).not.toContain("studio-budget");
  });

  it("composes render queues with distinct launch IDs", async () => {
    const project = await realpath(await mkdtemp(join(tmpdir(), "mds-render-launch-")));
    temporary.push(project);
    await mkdir(join(project, "videos/intro"), { recursive: true });
    await writeFile(join(project, "videos/intro/video.json"), JSON.stringify({
      $schema: "video", title: "Intro", render: { codec: "h264" }, format: { width: 1920, height: 1080 }, fps: 30,
    }));
    const renderer = { render: vi.fn() };
    const limits = { queued: 0, recent: 0 };
    const first = composeRenderJobQueue(project, renderer, limits);
    const second = composeRenderJobQueue(project, renderer, limits);
    const target = await first.prepare("intro");

    const a = first.enqueue(target);
    const b = second.enqueue(target);
    await Promise.all([first.shutdown(), second.shutdown()]);

    expect(a).toMatchObject({ ok: true });
    expect(b).toMatchObject({ ok: true });
    expect(b).not.toEqual(a);
  });

  it("keeps local video checks and renders off the Studio allowlist", () => {
    const { commands } = composeStudio("/missing/project", "/missing/config", vi.fn());
    expect(commands).not.toHaveProperty("check");
    expect(commands).not.toHaveProperty("render");
    const queueCommands = ["render-start", "render-cancel", "render-queue"];
    const mcp = composeMcpCatalog("/missing/project").tools.map(({ name }) => name);
    for (const name of queueCommands) {
      expect(commands).toHaveProperty(name);
      expect(cliCommands).not.toHaveProperty(name);
      expect(mcp).not.toContain(name);
      expect(studioAgentReads).not.toContain(name);
    }
    expect(mcp).not.toContain("render");
    expect(mcp).not.toContain("check");
    expect(studioAgentReads).not.toContain("render");
    expect(studioAgentReads).not.toContain("check");
    expect(cliCommands).toHaveProperty("render");
    expect(cliCommands).toHaveProperty("check");
  });

  it("uses the registered video metadata and keeps exact scene boundaries", async () => {
    const root = await mkdtemp(join(tmpdir(), "mds-studio-"));
    temporary.push(root);
    await mkdir(join(root, "videos", "good"), { recursive: true });
    await mkdir(join(root, "videos", "bad"));
    await mkdir(join(root, "theme"));
    await mkdir(join(root, "library", "music"), { recursive: true });
    await writeFile(join(root, "library", "music", "cue.wav"), "");
    await mkdir(join(root, "library", "sfx"));
    await writeFile(join(root, "library", "sfx", "impact.wav"), "");
    const generated = `library/sfx/generated/${"a".repeat(64)}/effect.wav`;
    await mkdir(join(root, generated, ".."), { recursive: true });
    await writeFile(join(root, generated), "");
    await writeFile(
      join(root, "library", "music", "library.json"),
      JSON.stringify({
        tracks: { cue: { file: "library/music/cue.wav", source: "Fixture", license: "CC0", bpm: 120 } },
      }),
    );
    await writeFile(join(root, "motion.json"), JSON.stringify({ name: "Kitchen demo" }));
    await writeFile(join(root, "theme", "tokens.json"), JSON.stringify({}));
    await writeFile(join(root, "theme", "sounds.json"), JSON.stringify({ sounds: {} }));
    await writeFile(
      join(root, "videos", "good", "video.json"),
      JSON.stringify({
        $schema: "video",
        title: "Good",
        fps: 30,
        format: { width: 1920, height: 1080 },
        render: { codec: "h264" },
        musicBeds: [{ trackId: "cue", startSeconds: 1, endSeconds: 4 }],
        soundEffects: [
          { path: "library/sfx/impact.wav", cue: "impact", sceneId: "ending", durationInFrames: 8 },
          { path: generated, frame: 2, durationInFrames: 3 },
        ],
      }),
    );
    const scene = {
      id: "opening",
      narration: "",
      intent: "Open",
      targetDurationSeconds: 1.01,
      visualNotes: "",
    };
    await writeFile(
      join(root, "videos", "good", "script.json"),
      JSON.stringify({
        $schema: "script",
        scenes: [scene, { ...scene, id: "ending", narration: "Goodbye.", cues: { impact: 4 } }],
      }),
    );
    await writeFile(join(root, "videos", "bad", "video.json"), "invalid");
    const prepareBundle = vi.fn(async () => "http://127.0.0.1:3101/bundle");
    const { commands } = composeStudio(root, root, prepareBundle);
    const project = await commands["studio-project"].run({});
    expect(project.name).toBe("Kitchen demo");
    expect(project.videos[0]).toMatchObject({
      title: "Good",
      durationInFrames: 61,
    });
    expect(project.errors).toEqual([{ path: "videos/bad/video.json", code: "invalid-video-json" }]);
    const preview = await commands["studio-preview"].run({ video: "good" });
    expect(preview.scenes).toEqual([
      { id: "opening", from: 0, duration: 31 },
      {
        id: "ending", from: 31, duration: 30,
        wordTimings: [{ word: "Goodbye", startSeconds: 0, endSeconds: 1 }],
      },
    ]);
    expect(preview.audio).toEqual([
      { track: "music", label: "cue.wav", path: "library/music/cue.wav", from: 30, duration: 31, ducking: [] },
      { track: "sound-effects", label: "impact", path: "library/sfx/impact.wav", from: 35, duration: 8 },
      { track: "sound-effects", label: "effect.wav", path: generated, from: 2, duration: 3 },
    ]);
    const origin = new URL(preview.url).origin;
    const iframe = {} as Window;
    const data = loadPreviewMessage(preview, 0);
    expect(data.beatGrids).toEqual([{ firstFrame: 30, framesPerBeat: 15, endFrame: 61 }]);
    expect(receiveMessage({ origin, source: iframe, data }, iframe, origin, studioMessage)).toEqual(data);
    await expect(commands["studio-preview"].run({ video: "bad" })).rejects.toMatchObject({
      code: "not-found",
    });
    expect(prepareBundle).toHaveBeenCalledOnce();
    expect(prepareBundle).toHaveBeenCalledWith(expect.objectContaining({ id: "good", fps: 30, durationInFrames: 61 }));
  });

  it("prepares and saves only the edited scene text in the original formatting", async () => {
    const root = await mkdtemp(join(tmpdir(), "mds-script-"));
    temporary.push(root);
    const folder = join(root, "videos", "good");
    const path = join(folder, "script.json");
    await mkdir(folder, { recursive: true });
    const scene =
      '{"intent" : "First", "id":"opening","visualNotes":"Keep", "targetDurationSeconds":1e0,"narration":"Before"}';
    const escapedKey = String.raw`narr\u0061tion`;
    const original = `\uFEFF{ "scenes": [${scene}, ${scene.replace("opening", "ending").replace("narration", escapedKey)}],\r\n"$schema": "script" }\r\n`;
    await writeFile(path, original);
    const { commands } = composeStudio(root, root, vi.fn());
    const snapshot = await commands["studio-script"].run({ videoSlug: "good" });
    const input = {
      videoSlug: "good",
      sceneId: "ending",
      expectedRevision: snapshot.revision,
      narration: 'After "quotes"',
      intent: "First",
    };

    await expect(commands["script-write"].prepare?.(input)).resolves.toEqual({
      path: "videos/good/script.json",
      currentRevision: snapshot.revision,
    });
    expect(await readFile(path, "utf8")).toBe(original);
    await commands["script-write"].run(input);
    expect(await readFile(path, "utf8")).toBe(
      original.replace(
        `"id":"ending","visualNotes":"Keep", "targetDurationSeconds":1e0,"${escapedKey}":"Before"`,
        `"id":"ending","visualNotes":"Keep", "targetDurationSeconds":1e0,"${escapedKey}":${JSON.stringify(input.narration)}`,
      ),
    );
    await expect(commands["script-write"].run(input)).rejects.toMatchObject({
      code: "conflict",
    });
    const edit = await commands["studio-undo-state"].run({});
    expect(edit).toMatchObject({ path: "videos/good/script.json" });
    const undo = { id: edit?.id };
    await expect(commands["studio-undo"].run(undo)).rejects.toMatchObject({
      code: "confirmation-required",
    });
    await commands["studio-undo"].run(undo, { confirm: async () => true });
    expect(await readFile(path, "utf8")).toBe(original);
  });

  it("undoes comment resolution and then restores the absence of the comments file", async () => {
    const root = await mkdtemp(join(tmpdir(), "mds-undo-"));
    temporary.push(root);
    const folder = join(root, "videos", "good");
    const path = join(folder, "comments.json");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "video.json"), "{}");
    const { commands } = composeStudio(root, root, vi.fn());
    const add = { videoSlug: "good", startFrame: 0, endFrame: 0, text: "Check title" };
    const { revision } = await commands["comments-add"].run(add);
    const before = await readFile(path, "utf8");
    const { comments: [comment] } = await commands.comments.run({ videoSlug: "good" });
    await commands["comments-resolve"].run({
      videoSlug: "good", id: comment.id, note: "Checked", expectedRevision: revision,
    });
    const confirm = async () => true;
    const undo = async () => commands["studio-undo"].run(
      { id: (await commands["studio-undo-state"].run({}))?.id }, { confirm },
    );
    await undo();
    expect(await readFile(path, "utf8")).toBe(before);
    await undo();
    await expect(readFile(path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(commands["studio-undo-state"].run({})).resolves.toBeNull();
  });

  it("keeps an external comment edit made after undo confirmation was requested", async () => {
    const root = await mkdtemp(join(tmpdir(), "mds-undo-conflict-"));
    temporary.push(root);
    const folder = join(root, "videos", "good");
    const path = join(folder, "comments.json");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "video.json"), "{}");
    const { commands } = composeStudio(root, root, vi.fn());
    await commands["comments-add"].run({ videoSlug: "good", startFrame: 0, endFrame: 0, text: "Check title" });
    const undo = await commands["studio-undo-state"].run({});
    await expect(commands["studio-undo"].run({ id: undo?.id }, {
      confirm: async () => {
        await writeFile(path, "External revision");
        return true;
      },
    })).rejects.toMatchObject({ code: "conflict" });
    expect(await readFile(path, "utf8")).toBe("External revision");
  });

  it.each(["project", "video"])("refuses undo after the %s directory is replaced", async (directory) => {
    const root = await mkdtemp(join(tmpdir(), "mds-undo-identity-"));
    temporary.push(root);
    const project = join(root, "project");
    const video = join(project, "videos", "good");
    const path = join(video, "comments.json");
    await mkdir(video, { recursive: true });
    await writeFile(join(video, "video.json"), "{}");
    const { commands } = composeStudio(project, root, vi.fn());
    await commands["comments-add"].run({ videoSlug: "good", startFrame: 0, endFrame: 0, text: "Check title" });
    const saved = await readFile(path, "utf8");
    const edit = await commands["studio-undo-state"].run({});
    const undo = { id: edit?.id };
    const moved = directory === "project" ? project : video;
    await expect(commands["studio-undo"].run(undo, {
      confirm: async () => {
        await rename(moved, join(root, "original"));
        await mkdir(video, { recursive: true });
        await writeFile(join(video, "video.json"), "{}");
        await writeFile(path, saved);
        return true;
      },
    })).rejects.toMatchObject({ code: "conflict" });
    expect(await readFile(path, "utf8")).toBe(saved);
    await expect(commands["studio-undo"].prepare(undo)).rejects.toMatchObject({ code: "conflict" });
  });

  it("prepares undo without writing or consuming the edit and declares both results", async () => {
    const root = await mkdtemp(join(tmpdir(), "mds-undo-prepare-"));
    temporary.push(root);
    const folder = join(root, "videos", "good");
    const path = join(folder, "comments.json");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "video.json"), "{}");
    const { commands } = composeStudio(root, root, vi.fn());
    const saved = await commands["comments-add"].run({ videoSlug: "good", startFrame: 0, endFrame: 0, text: "Check title" });
    const contents = await readFile(path, "utf8");
    const edit = await commands["studio-undo-state"].run({});
    const undo = { id: edit?.id };
    expect(commands["studio-undo"]).toHaveProperty("prepare");
    expect(commands["studio-undo"]).toHaveProperty("outputSchema");
    expect(commands["studio-undo-state"]).toHaveProperty("outputSchema");
    await expect(commands["studio-undo"].prepare(undo)).resolves.toEqual({
      path: saved.path, currentRevision: saved.revision,
    });
    expect(await readFile(path, "utf8")).toBe(contents);
    await expect(commands["studio-undo-state"].run({})).resolves.toEqual(edit);
    await expect(commands["studio-undo"].run(undo, { confirm: async () => true })).resolves.toEqual({ path: saved.path });
  });

  it("defaults to Dark and persists appearance across launches without writing project files", async () => {
    const root = await mkdtemp(join(tmpdir(), "mds-appearance-"));
    temporary.push(root);
    const start = () => composeStudio("/missing/project", root, vi.fn()).commands.appearance;
    await expect(start().run({})).resolves.toEqual({ appearance: "dark" });
    await expect(start().run({ appearance: "light" })).resolves.toEqual({
      appearance: "light",
    });
    await expect(start().run({})).resolves.toEqual({ appearance: "light" });
  });
});
