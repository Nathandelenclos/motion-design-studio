import { fileURLToPath } from "node:url";

// Both this source module and the bundled CLI are one directory below the package root.
export const bundledSkillsDirectory = fileURLToPath(new URL("../skills/", import.meta.url));
