import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./smoke-release.sh", import.meta.url));

test("the smoke check renders using a tarball copy and lockfile-installed dependency", (t) => {
  const root = mkdtempSync(join(tmpdir(), "mds-smoke-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cli = join(root, "package", "dist");
  const dependency = join(root, "node_modules", "locked-dependency");
  mkdirSync(cli, { recursive: true });
  mkdirSync(dependency, { recursive: true });
  writeFileSync(join(dependency, "index.js"), 'module.exports = "locked";');
  writeFileSync(join(root, "package", "package.json"),
    JSON.stringify({ dependencies: { "locked-dependency": "1.0.0" } }));
  writeFileSync(join(cli, "main.mjs"), `
    import assert from "node:assert/strict";
    import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
    import locked from "locked-dependency";
    assert.equal(locked, "locked");
    if (process.argv[2] === "init") {
      await assert.rejects(fetch("offline-init:"), /Network fetch is disabled/);
      assert.deepEqual(process.argv.slice(3), ["fixture", "--no-install"]);
      mkdirSync("fixture/videos/example/out", { recursive: true });
      writeFileSync("fixture/package.json", "{}");
      writeFileSync("fixture/videos/example/video.json", JSON.stringify({
        musicBeds: [{ startSeconds: 0 }, { startSeconds: 3 }],
      }));
      writeFileSync("fixture/videos/example/script.json", '{"scenes":[{},{}]}');
    } else {
      assert.deepEqual(process.argv.slice(2), ["render", "example", "--json"]);
      const script = JSON.parse(readFileSync("videos/example/script.json", "utf8"));
      assert.deepEqual(script.scenes, [{ targetDurationSeconds: 2 }]);
      const video = JSON.parse(readFileSync("videos/example/video.json", "utf8"));
      assert.deepEqual(video, { format: { width: 320, height: 180 } });
      const path = "videos/example/out/example.mp4";
      writeFileSync(path, "fixture-render");
      console.log(JSON.stringify({ path, durationSeconds: 2 }));
    }
  `);
  const archive = join(root, "package.tgz");
  execFileSync("tar", ["-czf", archive, "-C", root, "package"]);
  const bytes = readFileSync(archive);
  const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");

  const result = spawnSync("bash", [script, archive, integrity], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(archive), bytes);
});

test("the smoke check rejects a tarball whose bytes differ before extracting it", (t) => {
  const root = mkdtempSync(join(tmpdir(), "mds-smoke-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const archive = join(root, "package.tgz");
  writeFileSync(archive, "tampered bytes");
  const result = spawnSync("bash", [script, archive, "sha512-mismatch"], { cwd: root });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.toString(), "");
});
