import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(new URL("../workflows/ci.yml", import.meta.url), "utf8");

test("the gate requires the Chromium Studio suite", () => {
  const gate = workflow.split("\n  gate:\n")[1];
  assert.ok(gate, "CI must define a gate job");
  assert.match(gate, /^    needs: \[lint, typecheck, unit, build, e2e, test-guard\]$/m);
  assert.match(gate, /\["build", "e2e", "lint", "test-guard", "typecheck", "unit"\]/);
  const e2e = workflow.split("\n  e2e:\n")[1]?.split("\n\n  ")[0];
  assert.ok(e2e, "CI must define an e2e job");
  assert.match(e2e, /pnpm exec playwright install --with-deps chromium/);
  assert.match(e2e, /pnpm run test:e2e/);
});
