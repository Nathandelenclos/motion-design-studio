import {
  constants,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";
import type {
  ProjectContents,
  ProjectDirectory,
  ProjectWriteResult,
} from "../application/ports/project-directory.js";

export class NodeProjectDirectory implements ProjectDirectory {
  constructor(private readonly bundledSkillsDirectory: string) {}

  async write(
    directory: string,
    contents: ProjectContents,
    overwrite: boolean,
  ): Promise<ProjectWriteResult> {
    const existing = await entry(directory);
    if (existing && !existing.isDirectory()) {
      throw new Error("The project path must be a directory.");
    }
    if (existing && !overwrite) {
      const entries = await readdir(directory);
      if (entries.length > 0 && !entries.includes(".mds-init")) {
        throw new Error(
          "The project directory is not empty. Pass --force to replace generated files.",
        );
      }
    }

    await mkdir(directory, { recursive: true });
    const staging = join(directory, ".mds-init");
    await mkdir(staging).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
      throw new Error(
        `The init staging folder already exists: ${staging}. If no init is running, delete it and try again.`,
      );
    });

    try {
      if (!overwrite && (await readdir(directory)).some((name) => name !== ".mds-init")) {
        throw new Error(
          "The project directory is not empty. Pass --force to replace generated files.",
        );
      }
      const skills = (await readdir(this.bundledSkillsDirectory, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => ({ name, directory: join(".agents", "skills", name) }));
      const directories = [...contents.directories, ...skills.map((skill) => skill.directory)];
      for (const path of directories) {
        const existing = await entry(join(directory, path));
        if (existing && !existing.isDirectory()) {
          throw new Error(`Cannot create project directory: ${path}.`);
        }
      }
      const { audio, library, video } = contents.exampleMusic;
      const keepLibrary = Boolean(await entry(join(directory, library.path)));
      const generatedFiles = keepLibrary
        ? contents.files
        : { ...contents.files, [video.path]: video.content };
      const files = [
        ...(keepLibrary ? [] : [audio, library].map((file) => ({ ...file, replace: false }))),
        ...Object.entries(generatedFiles).map(([path, content]) => ({
          path,
          content,
          replace: overwrite,
        })),
      ];
      for (const skill of skills) {
        files.push({
          path: join(skill.directory, "SKILL.md"),
          content: await readFile(join(this.bundledSkillsDirectory, skill.name, "SKILL.md"), "utf8"),
          replace: overwrite,
        });
      }

      for (const [index, { path, content }] of files.entries()) {
        const existing = await entry(join(directory, path));
        if (existing && !existing.isFile()) {
          throw new Error(`Cannot replace project file: ${path}.`);
        }
        await writeFile(join(staging, String(index)), content);
      }
      for (const path of directories) {
        await mkdir(join(directory, path), { recursive: true });
      }
      const claudeSkills = join(directory, ".claude", "skills");
      if (!(await entry(claudeSkills))) {
        const target =
          process.platform === "win32" ? resolve(directory, ".agents/skills") : "../.agents/skills";
        await symlink(target, claudeSkills, "junction");
      }
      for (const [index, { path, replace }] of files.entries()) {
        const staged = join(staging, String(index));
        const destination = join(directory, path);
        if (replace) await rename(staged, destination);
        else await copyFile(staged, destination, constants.COPYFILE_EXCL);
      }
      return keepLibrary ? { preservedMusicLibrary: library.path } : {};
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
