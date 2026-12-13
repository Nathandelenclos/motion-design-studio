import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";

export async function isolateStudioNode() {
  const original = process.execPath;
  const directory = await mkdtemp(join(tmpdir(), "mds-studio-node-"));
  const executable = join(directory, "node");

  try {
    await copyFile(original, executable, constants.COPYFILE_FICLONE);
    await chmod(executable, 0o700);
    await promisify(execFile)(executable, ["--version"], { timeout: 5000 });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }

  // Studio checks the runtime's entire ancestry. Hosted runners use a writable tool cache.
  process.execPath = executable;
  return async () => {
    process.execPath = original;
    await rm(directory, { recursive: true, force: true });
  };
}
