import { constants, lstat, open, readdir, realpath } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { buffer } from "node:stream/consumers";
import { musicLibraryPath } from "../../music/index.js";
import type { VideoFile, VideoFiles } from "../application/ports/video-files.js";

export const maxDocumentBytes = 1024 * 1024;

export class NodeVideoFiles implements VideoFiles {
  async list(projectDirectory: string, videoSlug?: string): Promise<readonly VideoFile[] | null> {
    const directory = join(projectDirectory, "videos");
    const slugs = await videoDirectories(directory);
    if (slugs === null) return null;

    const videos: VideoFile[] = [];
    for (const slug of videoSlug === undefined ? slugs : slugs.filter((slug) => slug === videoSlug)) {
      videos.push({
        slug,
        contents: await readDocument(join(directory, slug, "video.json")),
      });
    }
    return videos;
  }

  async readMusicLibrary(projectDirectory: string): Promise<string | null> {
    if (!(await hasLocalParents(projectDirectory, musicLibraryPath))) return null;
    return readDocument(join(projectDirectory, musicLibraryPath));
  }

  async hasLocalAudioFile(projectDirectory: string, file: string): Promise<boolean> {
    try {
      const root = await realpath(projectDirectory);
      const target = join(root, file);
      if (relative(root, target).split(sep).includes("..") || !(await hasLocalParents(root, file))) return false;
      const info = await lstat(target);
      return info.isFile() && info.nlink === 1 && await realpath(target) === target;
    } catch {
      return false;
    }
  }
}

async function hasLocalParents(projectDirectory: string, path: string): Promise<boolean> {
  const segments = path.split("/").slice(0, -1);
  let directory = projectDirectory;
  try {
    for (const segment of segments) {
      directory = join(directory, segment);
      if (!(await lstat(directory)).isDirectory()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function videoDirectories(directory: string): Promise<string[] | null> {
  try {
    if (!(await lstat(directory)).isDirectory()) return null;
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return null;
  }
}

export async function readDocument(path: string): Promise<string | null> {
  try {
    if (!(await lstat(dirname(path))).isDirectory()) return null;
    if (!(await lstat(path)).isFile()) return null;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) return null;
      const contents = await buffer(
        file.createReadStream({
          start: 0,
          end: maxDocumentBytes,
          autoClose: false,
        }),
      );
      if (contents.length > maxDocumentBytes) return null;
      return new TextDecoder("utf-8", { fatal: true }).decode(contents);
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}
