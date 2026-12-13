import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./test/setup.ts"],
    include: ["src/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "test/architecture/fixtures/**"],
  },
});
