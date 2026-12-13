import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defineConfig } from "tsdown";
import ts from "typescript";

async function checkBundleImports(
  outDir: string,
  bundle: string,
  isAllowed: (specifier: string) => boolean,
) {
  const source = await readFile(join(outDir, bundle), "utf8");
  const { importedFiles } = ts.preProcessFile(source, true, true);
  const unexpected = importedFiles
    .map(({ fileName }) => fileName)
    .filter((name) => !isAllowed(name));
  if (unexpected.length > 0) {
    throw new Error(`Unexpected imports in ${bundle}: ${unexpected.join(", ")}`);
  }
}

export default defineConfig([
  {
    entry: {
      main: "src/cli/main.ts",
      "studio-server": "src/studio/server/start.ts",
      "render-worker": "src/catalog/render-worker-entry.ts",
    },
    deps: { alwaysBundle: [/^hono(?:\/|$)/, "@hono/node-server"] },
    platform: "node",
    format: "esm",
    target: "node22.12",
    fixedExtension: true,
    dts: false,
    onSuccess: ({ outDir }) =>
      checkBundleImports(
        outDir,
        "main.mjs",
        (name) => !/^(?:react(?:-dom)?|remotion)(?:\/|$)/.test(name),
      ),
  },
  {
    entry: { runtime: "src/runtime/index.ts" },
    platform: "browser",
    format: "esm",
    target: "es2022",
    fixedExtension: true,
    clean: false,
    dts: true,
    onSuccess({ outDir }) {
      const allowed = new Set(["react", "react/jsx-runtime", "remotion"]);
      return checkBundleImports(outDir, "runtime.mjs", (name) => allowed.has(name));
    },
  },
  {
    entry: { preview: "src/studio/preview/entry.tsx" },
    platform: "browser",
    format: "esm",
    target: "es2022",
    fixedExtension: true,
    clean: false,
    dts: false,
    copy: "src/studio/preview/preview.css",
  },
]);
