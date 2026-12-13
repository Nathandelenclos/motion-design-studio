import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function createStartFile(origin: string, token: string) {
  const directory = await mkdtemp(join(tmpdir(), "mds-start-"));
  const path = join(directory, "studio.html");
  const url = new URL("/", origin);
  url.hash = encodeURIComponent(token);
  const remove = () => rm(directory, { recursive: true, force: true });
  try {
    await writeFile(
      path,
      `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${url.href}"><title>Open Motion Design Studio</title>`,
      { mode: 0o600, flag: "wx" },
    );
    return { path, remove };
  } catch (error) {
    await remove();
    throw error;
  }
}
