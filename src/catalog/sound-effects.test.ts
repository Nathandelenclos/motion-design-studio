import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    await expect(commands.sfx.run({ videoSlug: "demo", placement }, { projectRoot: project }))
      .rejects.toMatchObject({ code: "confirmation-required" });
  });

  it("refuses a placement after its video document changes", async () => {
    await writeFile(join(project, placement.path), createExampleMusic().audio);
    const request = { videoSlug: "demo", placement };
    const { currentRevision } = await commands.sfx.prepare(request, { projectRoot: project });
    await commands.sfx.run({ ...request, expectedRevision: currentRevision }, { projectRoot: project });
    await expect(commands.sfx.run({ ...request, expectedRevision: currentRevision }, { projectRoot: project }))
      .rejects.toMatchObject({ code: "conflict" });
  });

  it("refuses a symlink without writing the placement", async () => {
    await writeFile(join(base, "outside.wav"), createExampleMusic().audio);
    await symlink(join(base, "outside.wav"), join(project, placement.path));
    const document = join(project, "videos", "demo", "video.json");
    const before = await readFile(document, "utf8");
    await expect(commands.sfx.run({ videoSlug: "demo", placement }, { projectRoot: project }))
      .rejects.toMatchObject({ code: "forbidden" });
    expect(await readFile(document, "utf8")).toBe(before);
  });

  it("quotes through the CLI without opening a provider call", async () => {
    const output = { log: vi.fn(), error: vi.fn() };
    await expect(generation.prepare(prompt, { project, configuration })).resolves.toEqual({ estimate: 6000, overwrites: [] });
    await expect(runCli(["sfx-generate", prompt.text, "--duration", "3", "--estimate-only", "--json"], output, { project, configuration })).resolves.toBe(0);
    expect(output.log).toHaveBeenCalledWith(JSON.stringify({ estimate: 6000 }));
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
    expect(first).toMatchObject({ estimate: 6000, path: expect.stringMatching(/^library\/sfx\/generated\/.*\/effect.wav$/), durationSeconds: 3 });
    await expect(generation.run(prompt, scope)).resolves.toEqual({ ...first, estimate: 0 });
    expect(generate).toHaveBeenCalledOnce();
    if (!first.path) throw new Error("Missing effect path.");
    expect(await readFile(join(project, first.path))).toEqual(Buffer.from(createExampleMusic().audio));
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
    expect(result).toMatchObject({ chargedOverEstimate: true, path: expect.any(String) });
    await expect(generation.run(prompt, scope)).resolves.toEqual({ ...result, estimate: 0 });
    expect(generate).toHaveBeenCalledOnce();
  });

  it("can request a distinct take when a billed clip is missing", async () => {
    const scope = { project, configuration, confirm };
    const first = await generation.run({ ...prompt, maxCost: 6000 }, scope);
    if (!first.path) throw new Error("Missing first take.");
    await rm(join(project, first.path, ".."), { recursive: true });
    await expect(generation.run({ ...prompt, maxCost: 6000 }, scope)).rejects.toMatchObject({ code: "conflict" });
    const second = await generation.run({ ...prompt, take: 2, maxCost: 6000 }, scope);
    expect(second.path).not.toBe(first.path);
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
