#!/usr/bin/env bash
set -euo pipefail

# Run from the repository root after pnpm build, or from the packed CLI fixture in CI.
if [[ "${1:-}" != --installed ]]; then
  package_dir=$(mktemp -d)
  trap 'rm -rf "$package_dir"' EXIT
  archive=$(npm pack --offline --ignore-scripts --pack-destination "$package_dir")
  cd "$package_dir"
  npm install --ignore-scripts --no-audit --no-fund "./$archive"
fi
test -x ./node_modules/.bin/motion-design-studio
mkdir -p videos/demo/physics
cat > videos/demo/physics/main.json <<'JSON'
{"source":"scene.mjs","seed":42,"fps":30,"stepsPerFrame":2,"frameCount":3}
JSON
cat > videos/demo/physics/scene.mjs <<'JS'
export default ({ random }) => ({
  gravity: [0, -9.81, 0],
  bodies: [{ type: "dynamic", position: [random(), 2, 0], collider: { type: "sphere", radius: 0.25 } }],
});
JS
npx --offline --no -- motion-design-studio bake demo --json > result.json
cp videos/demo/physics/main.mdsb first.mdsb
revision=$(node -p 'require("./result.json").revision')
npx --offline --no -- motion-design-studio bake demo --expected-revision "$revision" --json > result.json
cmp first.mdsb videos/demo/physics/main.mdsb
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const result = JSON.parse(readFileSync("result.json", "utf8"));
assert.equal(result.path, "videos/demo/physics/main.mdsb");
const bytes = readFileSync(result.path);
assert.equal(bytes.subarray(0, 4).toString("ascii"), "MDSB");
assert.equal(bytes.readUInt32LE(8), 3);
assert.ok(bytes.readFloatLE(80 + 2 * 28 + 4) < bytes.readFloatLE(80 + 4));
assert.equal(result.bakeKey, createHash("sha256")
  .update(JSON.stringify([result.fingerprint, "@dimforge/rapier3d-deterministic-compat", "0.21.0"]))
  .digest("hex"));
JS
