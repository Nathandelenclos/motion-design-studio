import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({
  configFile: false,
  root: fileURLToPath(new URL("../", import.meta.url)),
  server: { middlewareMode: true, ws: false, watch: null },
});

try {
  const { commandReference } = await server.ssrLoadModule("/src/catalog/command-reference.ts");
  await writeFile(new URL("../site/content/docs/cli.mdx", import.meta.url), commandReference());
} finally {
  await server.close();
}
