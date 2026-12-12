import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/cli/main.ts"],
  platform: "node",
  format: "esm",
  target: "node26",
  fixedExtension: true,
  dts: false,
});
