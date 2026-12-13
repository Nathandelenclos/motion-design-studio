import { constants, lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import type { VideoFile, VideoFiles } from "../application/ports/video-files.js";

const maxVideoFileBytes = 1024 * 1024;

export class NodeVideoFiles implements VideoFiles {
  async list(projectDirectory: string): Promise<readonly VideoFile[] | null> {
    const directory = join(projectDirectory, "videos");
    const slugs = await videoDirectories(directory);
    if (slugs === null) return null;

    const videos: VideoFile[] = [];
    for (const slug of slugs) {
      videos.push({
        slug,
        contents: await readVideoFile(join(directory, slug, "video.json")),
      });
    }
    return videos;
  }
}

async function videoDirectories(directory: string): Promise<string[] | null> {
  try {
    if (!(await lstat(directory)).isDirectory()) return null;
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return null;
  }
}

async function readVideoFile(path: string): Promise<string | null> {
  try {
    if (!(await lstat(path)).isFile()) return null;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) return null;
      const contents = await buffer(
        file.createReadStream({
          start: 0,
          end: maxVideoFileBytes,
          autoClose: false,
        }),
      );
      if (contents.length > maxVideoFileBytes) return null;
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(contents);
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
