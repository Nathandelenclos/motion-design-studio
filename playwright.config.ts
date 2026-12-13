import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./test/studio",
  workers: 1,
  timeout: 60_000,
  use: { browserName: "chromium" },
});
