import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { RenderInternals } from "@remotion/renderer";

const cli = resolve("dist/main.mjs");
const output = resolve(process.argv[2] ?? "site/public/gallery-media");

function runCli(cwd, args) {
  return JSON.parse(execFileSync(process.execPath, [cli, ...args, "--json"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }));
}

await mkdir(output, { recursive: true });
await mkdir("out", { recursive: true });
const work = await mkdtemp(resolve("out/gallery-"));

try {
  for (const [slug, subtitles] of [
    ["rain-to-river", ["--subtitles", "srt"]],
    ["signal-speaker", []],
    ["sunset-social", ["--subtitles", "both"]],
  ]) {
    const cwd = resolve(work, slug);
    await cp(resolve("examples", slug), cwd, {
      recursive: true,
      filter: (source) => !["out", ".remotion", ".mds", "node_modules"].includes(basename(source)),
    });
    if (slug === "signal-speaker") {
      const configPath = resolve(cwd, "videos", slug, "video.json");
      const config = JSON.parse(await readFile(configPath, "utf8"));
      const { trackId, volume, fadeInSeconds, fadeOutSeconds } = config.musicBeds[0];
      const bed = runCli(cwd, ["music-fit", slug, "--track", trackId, "--mode", "loop"]);
      config.musicBeds[0] = { ...bed, volume, fadeInSeconds, fadeOutSeconds };
      await writeFile(configPath, JSON.stringify(config));
    }
    const { path, subtitlesPath, warnings } = runCli(cwd, ["render", slug, ...subtitles]);
    for (const warning of warnings ?? []) {
      assert.doesNotMatch(warning, /has no narration word timestamps/, `${slug}: ${warning}`);
      console.warn(`${slug}: ${warning}`);
    }

    const video = resolve(output, `${slug}.mp4`);
    const poster = resolve(output, `${slug}.jpg`);
    const captions = resolve(output, `${slug}.vtt`);
    await copyFile(resolve(cwd, path), video);

    await RenderInternals.callFf({
      bin: "ffmpeg",
      args: ["-nostdin", "-y", "-ss", "1.25", "-i", video, "-frames:v", "1", poster],
      logLevel: "error",
      indent: false,
      binariesDirectory: null,
      cancelSignal: undefined,
    });
    if (subtitles.length) {
      assert.ok(subtitlesPath, `${slug}: missing narration subtitles`);
      const srt = await readFile(resolve(cwd, subtitlesPath), "utf8");
      const timestamps = /^(\d{2}:\d{2}:\d{2}),(\d{3}) --> (\d{2}:\d{2}:\d{2}),(\d{3})$/gm;
      const cues = srt.replace(timestamps, "$1.$2 --> $3.$4");
      assert.notEqual(cues, srt, `${slug}: no caption timestamps`);
      await writeFile(captions, `WEBVTT\n\n${cues}`);
    } else {
      await copyFile(resolve(cwd, "captions.vtt"), captions);
    }
    for (const media of [video, poster, captions]) {
      assert.ok((await stat(media)).size > 0, `Empty gallery media: ${media}`);
    }
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
