export const projectFormatVersion = 1;

export type ProjectManifest = Readonly<{
  name: string;
  formatVersion: typeof projectFormatVersion;
}>;

export function createProjectManifest(name: string): ProjectManifest {
  if (name.trim().length === 0 || name.includes("\0")) {
    throw new Error("Invalid project name.");
  }
  return Object.freeze({ name, formatVersion: projectFormatVersion });
}
