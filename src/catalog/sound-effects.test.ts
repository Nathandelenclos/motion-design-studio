import { cp, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../cli/run.js";
import { createExampleMusic } from "../music/index.js";
import { cost } from "../shared/index.js";
import type { SoundEffectGenerator } from "../sound-effects/index.js";
import { commands, composeSoundEffectGeneration, prepareVideoCompositions } from "./compose.js";

describe("sound effect commands", () => {
  let base: string;
  let project: string;
  let configuration: string;
  const prompt = { text: "Mechanical click", durationSeconds: 3 };
  const placement = { path: "library/sfx/click.wav", sceneId: "last", cue: "land", durationInFrames: 15 };
  const videoDocument = "videos/demo/video.json";
  const confirm = async () => true;
  const generate = vi.fn<SoundEffectGenerator["generate"]>();
  const generation = composeSoundEffectGeneration({
    provider: "elevenlabs", requestVersion: "test", estimate: () => cost(6000), generate,
  });

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "mds-sound-effects-"));
    project = join(base, "project");
    configuration = join(base, "config");
    await mkdir(join(project, "library", "sfx"), { recursive: true });
    await writeFile(join(project, "motion.json"), JSON.stringify({ budget: { usdMicros: 24000 } }));
    await mkdir(join(project, "videos", "demo"), { recursive: true });
    await writeFile(join(project, "videos", "demo", "video.json"), JSON.stringify({
      $schema: "../../.schemas/video.json", title: "Test", format: { width: 1080, height: 1080 }, fps: 30, render: { codec: "h264" },
    }));
    await writeFile(join(project, "videos", "demo", "script.json"), JSON.stringify({
      $schema: "../../.schemas/script.json",
      scenes: ["first", "last"].map((id) => ({
        id, narration: "", intent: "Show the product", targetDurationSeconds: 1, visualNotes: "",
        ...(id === "last" && { cues: { land: 2 } }),
      })),
    }));
    generate.mockReset().mockImplementation(async (_request, permit) => {
      await permit.consume();
      return {
        kind: "succeeded", audio: createExampleMusic().audio,
        usage: { cost: cost(6000), units: { credits: 120, seconds: 3 } },
      };
    });
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("adds a named placement through the CLI and exposes the same frames to rendering", async () => {
    await writeFile(join(project, placement.path), createExampleMusic().audio);
    const output = { log: vi.fn(), error: vi.fn() };
    const request = { videoSlug: "demo", placement };
    const { currentRevision } = await commands.sfx.prepare(request, { projectRoot: project });
    await expect(runCli(["sfx", "--input-json", JSON.stringify({ ...request, expectedRevision: currentRevision }), "--json"], output, { project })).resolves.toBe(0);
    const result = await prepareVideoCompositions({ projectDirectory: project });
    expect(result.errors).toEqual([]);
    expect(result.videos[0].soundEffects).toEqual([{
      path: placement.path, cue: "land", sceneId: "last", startFrame: 32, durationInFrames: 15,
    }]);
  });

  it("requires a revision for unattended placement", async () => {
    await writeFile(join(project, placement.path), createExampleMusic().audio);
    const document = join(project, videoDocument);
    const before = await readFile(document, "utf8");
    await expect(commands.sfx.run({ videoSlug: "demo", placement }, { projectRoot: project }))
      .rejects.toMatchObject({ code: "confirmation-required" });
    expect(await readFile(document, "utf8")).toBe(before);
  });

  it("refuses a placement after its video document changes", async () => {
    await writeFile(join(project, placement.path), createExampleMusic().audio);
    const request = { videoSlug: "demo", placement };
    const { currentRevision } = await commands.sfx.prepare(request, { projectRoot: project });
    await commands.sfx.run({ ...request, expectedRevision: currentRevision }, { projectRoot: project });
    const document = join(project, videoDocument);
    const before = await readFile(document, "utf8");
    const stale = { ...request, placement: { ...placement, durationInFrames: 5 }, expectedRevision: currentRevision };
    await expect(commands.sfx.run(stale, { projectRoot: project }))
      .rejects.toMatchObject({ code: "conflict" });
    expect(await readFile(document, "utf8")).toBe(before);
  });

  it.each([["a symlink", symlink], ["a hard link", link]] as const)("refuses %s without writing the placement", async (_name, makeLink) => {
    await writeFile(join(base, "outside.wav"), createExampleMusic().audio);
    await makeLink(join(base, "outside.wav"), join(project, placement.path));
    const document = join(project, "videos", "demo", "video.json");
    const before = await readFile(document, "utf8");
    await expect(commands.sfx.run({ videoSlug: "demo", placement }, { projectRoot: project }))
      .rejects.toMatchObject({ code: "forbidden" });
    expect(await readFile(document, "utf8")).toBe(before);
  });

  it("excludes a video that directly declares a hard-linked sound effect", async () => {
    const outside = join(base, "outside.wav");
    await writeFile(outside, createExampleMusic().audio);
    await link(outside, join(project, placement.path));
    const document = join(project, "videos", "demo", "video.json");
    await writeFile(document, JSON.stringify({
      ...JSON.parse(await readFile(document, "utf8")), soundEffects: [placement],
    }));
    const result = await prepareVideoCompositions({ projectDirectory: project });
    expect(result.videos).toEqual([]);
    expect(result.errors).toMatchObject([{ fields: [{ path: "soundEffects.0.path" }] }]);
  });

  it("quotes through the CLI without opening a provider call", async () => {
    const output = { log: vi.fn(), error: vi.fn() };
    const filesBefore = (await readdir(base, { recursive: true })).sort();
    const fetcher = vi.fn<typeof fetch>();
    const original = process.env;
    const readCredential = vi.fn(() => "synthetic-credential-canary");
    vi.stubGlobal("fetch", fetcher);
    process.env = new Proxy(original, {
      get: (env, name) => name === "ELEVENLABS_API_KEY" ? readCredential() : Reflect.get(env, name),
    });
    try {
      await expect(generation.prepare(prompt, { project, configuration })).resolves.toEqual({ estimate: 6000, overwrites: [] });
      await expect(runCli(["sfx-generate", prompt.text, "--duration", "3", "--estimate-only", "--json"], output, { project, configuration })).resolves.toBe(0);
      expect(output.log).toHaveBeenCalledWith(JSON.stringify({ estimate: 60000 }));
      expect(fetcher).not.toHaveBeenCalled();
      expect(readCredential).not.toHaveBeenCalled();
      expect(generate).not.toHaveBeenCalled();
      expect((await readdir(base, { recursive: true })).sort()).toEqual(filesBefore);
    } finally {
      process.env = original;
      vi.unstubAllGlobals();
    }
  });

  it("refuses to start generation above the caller's ceiling", async () => {
    const scope = { project, configuration, confirm };
    await expect(generation.run({ ...prompt, maxCost: 5999 }, scope))
      .rejects.toMatchObject({ code: "confirmation-required" });
    expect(generate).not.toHaveBeenCalled();
  });

  it("reuses generated local audio", async () => {
    const scope = { project, configuration, confirm };
    const first = await generation.run({ ...prompt, maxCost: 6000 }, scope);
    expect(first).toEqual({
      estimate: 6000,
      result: { path: expect.stringMatching(/^library\/sfx\/generated\/.*\/effect.wav$/), durationSeconds: 3 },
    });
    await expect(generation.run(prompt, scope)).resolves.toEqual({ ...first, estimate: 0 });
    expect(generate).toHaveBeenCalledOnce();
    if (!first.result) throw new Error("Missing effect path.");
    expect(await readFile(join(project, first.result.path))).toEqual(Buffer.from(createExampleMusic().audio));
  });

  it("keeps the paid clip when reported cost exceeds the estimate", async () => {
    generate.mockImplementationOnce(async (_request, permit) => {
      await permit.consume();
      return {
        kind: "succeeded", audio: createExampleMusic().audio,
        usage: { cost: cost(6001), units: { credits: 121, seconds: 3 } },
      };
    });
    const scope = { project, configuration, confirm };
    const result = await generation.run({ ...prompt, maxCost: 6000 }, scope);
    expect(result).toMatchObject({ result: { chargedOverEstimate: true, path: expect.any(String) } });
    await expect(generation.run(prompt, scope)).resolves.toEqual({ ...result, estimate: 0 });
    expect(generate).toHaveBeenCalledOnce();
  });

  it("debits an overrun from the unattended grant before authorizing another take", async () => {
    const scope = { project, configuration };
    await commands["spending-grant"].run({ usdMicros: 9000 }, { ...scope, confirm });
    generate.mockImplementationOnce(async (_request, permit) => {
      await permit.consume();
      return {
        kind: "succeeded", audio: createExampleMusic().audio,
        usage: { cost: cost(9000), units: { credits: 180, seconds: 3 } },
      };
    });
    const request = { ...prompt, maxCost: 6000 };
    await generation.run(request, scope);
    const cheaper = composeSoundEffectGeneration({ provider: "elevenlabs", requestVersion: "test", estimate: () => cost(2000), generate });
    await expect(cheaper.run({ ...request, take: 2 }, scope)).rejects.toMatchObject({ code: "budget-exceeded" });
    expect(generate).toHaveBeenCalledOnce();
  });

  it("refuses a copied audio and receipt pair bound to a different prompt", async () => {
    const scope = { project, configuration, confirm };
    const request = { ...prompt, maxCost: 6000 };
    const first = await generation.run(request, scope);
    const other = { ...request, text: "Different effect" };
    const second = await generation.run(other, scope);
    if (!first.result || !second.result) throw new Error("Missing audio.");
    const target = dirname(join(project, second.result.path));
    await rm(target, { recursive: true });
    await cp(dirname(join(project, first.result.path)), target, { recursive: true });
    await expect(generation.run(other, scope)).rejects.toMatchObject({ code: "check-failed" });
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it.each(["effect.wav", "receipt.json"])("refuses a cache entry with a hard-linked %s", async (name) => {
    const scope = { project, configuration, confirm };
    const request = { ...prompt, maxCost: 6000 };
    const generated = await generation.run(request, scope);
    if (!generated.result) throw new Error("Missing audio.");
    const cacheFile = join(dirname(join(project, generated.result.path)), name);
    const outside = join(base, name);
    await writeFile(outside, await readFile(cacheFile));
    await rm(cacheFile);
    await link(outside, cacheFile);
    await expect(generation.run(request, scope)).rejects.toMatchObject({ code: "forbidden" });
    expect(generate).toHaveBeenCalledOnce();
  });

  it("can request a distinct take when a billed clip is missing", async () => {
    const scope = { project, configuration, confirm };
    const first = await generation.run({ ...prompt, maxCost: 6000 }, scope);
    if (!first.result) throw new Error("Missing first take.");
    await rm(dirname(join(project, first.result.path)), { recursive: true });
    await expect(generation.run({ ...prompt, maxCost: 6000 }, scope)).rejects.toMatchObject({ code: "conflict" });
    const second = await generation.run({ ...prompt, take: 2, maxCost: 6000 }, scope);
    expect(second.result?.path).not.toBe(first.result.path);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("keeps an uncertain claim and prevents the same paid call from starting again", async () => {
    generate.mockImplementationOnce(async (_request, permit) => {
      await permit.consume();
      return { kind: "uncertain" };
    });
    const scope = { project, configuration, confirm };
    const request = { ...prompt, maxCost: 6000 };
    await expect(generation.run(request, scope)).rejects.toMatchObject({ code: "provider-outcome-uncertain" });
    await expect(generation.run(request, scope)).rejects.toMatchObject({ code: "conflict" });
    expect(generate).toHaveBeenCalledOnce();
  });
});
