import { link, lstat, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectContents, ProjectDirectory } from "../application/ports/project-directory.js";

export class NodeProjectDirectory implements ProjectDirectory {
  async write(directory: string, contents: ProjectContents, overwrite: boolean): Promise<void> {
    const existing = await entry(directory);
    if (existing && !existing.isDirectory()) {
      throw new Error("The project path must be a directory.");
    }
    if (existing && !overwrite && (await readdir(directory)).length > 0) {
      throw new Error(
        "The project directory is not empty. Pass --force to replace generated files.",
      );
    }

    await mkdir(directory, { recursive: true });
    const staging = join(directory, ".mds-init");
    await mkdir(staging).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      throw new Error("The project directory already contains .mds-init.");
    });

    try {
      if (!overwrite && (await readdir(directory)).some((name) => name !== ".mds-init")) {
        throw new Error(
          "The project directory is not empty. Pass --force to replace generated files.",
        );
      }
      for (const path of contents.directories) {
        const existing = await entry(join(directory, path));
        if (existing && !existing.isDirectory()) {
          throw new Error(`Cannot create project directory: ${path}.`);
        }
      }
      const files = Object.entries(contents.files);
      for (const [index, [path, content]] of files.entries()) {
        const existing = await entry(join(directory, path));
        if (existing && !existing.isFile()) {
          throw new Error(`Cannot replace project file: ${path}.`);
        }
        await writeFile(join(staging, String(index)), content);
      }
      for (const path of contents.directories) {
        await mkdir(join(directory, path), { recursive: true });
      }
      for (const [index, [path]] of files.entries()) {
        const staged = join(staging, String(index));
        const destination = join(directory, path);
        if (overwrite) await rename(staged, destination);
        else await link(staged, destination);
      }
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
}

async function entry(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}
