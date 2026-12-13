import { constants } from "node:fs";
import { copyFile, link } from "node:fs/promises";

export async function publishFile(source: string, destination: string, { copyFallback = true } = {}) {
  await link(source, destination).catch((error: NodeJS.ErrnoException) => {
    if (copyFallback && ["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(error.code ?? "")) {
      return copyFile(source, destination, constants.COPYFILE_EXCL);
    }
    throw error;
  });
}
