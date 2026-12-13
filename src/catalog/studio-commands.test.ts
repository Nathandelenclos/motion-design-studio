import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { composeStudio } from "./compose.js";

const temporary: string[] = [];
afterEach(async () => {
  for (const root of temporary.splice(0)) await rm(root, { force: true, recursive: true });
});

describe("Studio project commands", () => {
  it("uses the registered video metadata and keeps exact scene boundaries", async () => {
    const root = await mkdtemp(join(tmpdir(), "mds-studio-"));
    temporary.push(root);
    await mkdir(join(root, "videos", "good"), { recursive: true });
    await mkdir(join(root, "videos", "bad"));
    await mkdir(join(root, "theme"));
    await mkdir(join(root, "library", "music"), { recursive: true });
    await writeFile(join(root, "library", "music", "cue.wav"), "");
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
        scenes: [scene, { ...scene, id: "ending", narration: "Goodbye." }],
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
    ]);
    await expect(commands["studio-preview"].run({ video: "bad" })).rejects.toMatchObject({
      code: "not-found",
    });
    expect(prepareBundle).toHaveBeenCalledOnce();
    expect(prepareBundle).toHaveBeenCalledWith(expect.objectContaining({ id: "good", fps: 30, durationInFrames: 61 }));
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
