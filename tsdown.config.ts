import { defineConfig } from "tsdown";

export default defineConfig([
  {
    entry: ["src/cli/main.ts"],
    platform: "node",
    format: "esm",
    target: "node22.12",
    fixedExtension: true,
    dts: false,
  },
  {
    entry: ["src/runtime/runtime.ts"],
    platform: "browser",
    format: "esm",
    fixedExtension: true,
    dts: true,
  },
]);
