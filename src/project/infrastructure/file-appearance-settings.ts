import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  Appearance,
  AppearanceSettings,
} from "../application/use-cases/configure-appearance.js";

export class FileAppearanceSettings implements AppearanceSettings {
  constructor(private readonly directory: string) {}

  async read(): Promise<unknown> {
    try {
      return (await readFile(join(this.directory, "studio-appearance"), "utf8")).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }

  async save(appearance: Appearance) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const temporary = join(this.directory, `appearance-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, appearance, { mode: 0o600, flag: "wx" });
      await rename(temporary, join(this.directory, "studio-appearance"));
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
