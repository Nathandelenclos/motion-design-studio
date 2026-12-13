import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPreviewMessage, receiveMessage, studioMessage } from "../studio/protocol.js";
import { composeStudio } from "./compose.js";

const temporary: string[] = [];
afterEach(async () => {
  for (const root of temporary.splice(0)) await rm(root, { force: true, recursive: true });
});

describe("Studio project commands", () => {
  it("keeps local video checks and renders off the Studio allowlist", () => {
    const { commands } = composeStudio("/missing/project", "/missing/config", vi.fn());
    expect(commands).not.toHaveProperty("check");
    expect(commands).not.toHaveProperty("render");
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
        tracks: { cue: { file: "library/music/cue.wav", source: "Fixture", license: "CC0" } },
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
