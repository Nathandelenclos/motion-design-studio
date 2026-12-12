import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const guard = join(dirname(fileURLToPath(import.meta.url)), "test-guard.js");
// Built from parts so the guard does not flag its own tests.
const marked = (call, marker) => `${call}.${marker}("x", () => {});\n`;
const two = 'it("a", () => {});\nit("b", () => {});\n';
const config = (lines) => `export default { test: { coverage: { thresholds: { lines: ${lines} } } } };\n`;

/** Commits `before`, applies `change`, commits again and runs the guard on that range. */
function run(context, change, before = {}, approve = false) {
  const dir = mkdtempSync(join(tmpdir(), "test-guard-"));
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
  const write = (path, content) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "c", "--allow-empty", "--no-verify");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  for (const [path, content] of Object.entries({ "src/a.test.ts": two, "vitest.config.ts": config(80), ...before })) {
    write(path, content);
  }
  const base = commit();
  change({
    write,
    remove: (path) => rmSync(join(dir, path)),
    rename: (from, to) => {
      mkdirSync(dirname(join(dir, to)), { recursive: true });
      renameSync(join(dir, from), join(dir, to));
    },
  });
  let script = guard;
  if (approve) {
    const trusted = mkdtempSync(join(tmpdir(), "test-guard-approved-"));
    context.after(() => rmSync(trusted, { recursive: true, force: true }));
    writeFileSync(join(trusted, "package.json"), '{"type":"module"}');
    writeFileSync(join(trusted, "risk-gate.js"), "export const verifyApproval = async () => true;");
    script = join(trusted, "test-guard.js");
    copyFileSync(guard, script);
  }
  return spawnSync(process.execPath, [script, base, commit()], { cwd: dir, encoding: "utf8" });
}

const passes = {
  "no change": () => {},
  "added test": ({ write }) => write("src/a.test.ts", `${two}it("c", () => {});\n`),
  "test renamed to another test": ({ rename }) => rename("src/a.test.ts", "src/b/a.test.ts"),
  "tests moved between files": ({ write }) => {
    write("src/a.test.ts", 'it("a", () => {});\n');
    write("src/b.test.ts", 'it("b", () => {});\n');
  },
  "raised threshold": ({ write }) => write("vitest.config.ts", config(90)),
  "markers outside test files": ({ write }) => write("src/a.ts", marked("it", "skip")),
  "architecture fixtures": ({ write }) => write("test/architecture/fixtures/x/src/a.test.ts", marked("it", "only")),
};

const failures = {
  "deleted test file": [({ remove }) => remove("src/a.test.ts"), /deleted test file/],
  "test renamed to a non-test name": [({ rename }) => rename("src/a.test.ts", "src/a.ts"), /no longer run/],
  "test moved out of the runner paths": [({ rename }) => rename("src/a.test.ts", "docs/a.test.ts"), /no longer run/],
  "removed test case": [({ write }) => write("src/a.test.ts", 'it("a", () => {});\n'), /2 to 1/],
  "commented out test": [({ write }) => write("src/a.test.ts", 'it("a", () => {});\n// it("b", () => {});\n'), /2 to 1/],
  "lowered threshold": [({ write }) => write("vitest.config.ts", config(70)), /threshold lines: 80 to 70/],
  "removed threshold": [({ write }) => write("vitest.config.ts", "export default {};\n"), /threshold lines: 80 to none/],
  "deleted config": [({ remove }) => remove("vitest.config.ts"), /threshold lines/],
};
for (const [call, marker] of [
  ["it", "skip"],
  ["test", "only"],
  ["describe", "skip"],
  ["suite", "only"],
  ["it.concurrent", "skip"],
  ["it", "skipIf"],
  ["test", "runIf"],
  ["it", "todo"],
  ["it", "fails"],
  ["context", "skip"],
  ["t", "todo"],
]) {
  failures[`${call} ${marker}`] = [({ write }) => write("src/b.test.ts", marked(call, marker)), /disabled or focused/];
}
for (const option of ["skip", "only", "todo"]) {
  failures[`${option} option`] = [
    ({ write }) => write("test/architecture/b.test.js", `test("x",\n  { ${option}: true },\n  () => {});\n`),
    /disabled or focused/,
  ];
}

for (const [name, change] of Object.entries(passes)) {
  test(`passes: ${name}`, (context) => {
    const result = run(context, change);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}

for (const [name, [change, message]] of Object.entries(failures)) {
  test(`fails: ${name}`, (context) => {
    const result = run(context, change);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, message);
    assert.match(result.stdout, /maintainer must approve/);
  });
}

test("fails: missing or malformed revisions", () => {
  for (const args of [[], ["--all", "HEAD"]]) {
    const result = spawnSync(process.execPath, [guard, ...args], { encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /usage:/);
  }
});

test("fails: CI script test moved out of the runner paths", (context) => {
  const result = run(context, ({ rename }) => rename(".github/scripts/x.test.js", "docs/x.test.js"), {
    ".github/scripts/x.test.js": two,
  });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /no longer run/);
});

test("reports a file name with shell and option characters as data", (context) => {
  const path = "src/-it's $(x) é.test.ts";
  const result = run(context, ({ remove }) => remove(path), { [path]: two });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stdout.includes(`deleted test file: ${path}`), result.stdout);
});

test("a valid risk-gate approval permits a test file deletion", (context) => {
  const result = run(context, ({ remove }) => remove("src/a.test.ts"), {}, true);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /deletion approved/);
});

test("a valid risk-gate approval leaves other test weakening blocked", (context) => {
  const result = run(context, ({ remove, write }) => {
    remove("src/a.test.ts");
    write("src/b.test.ts", 'it("a", () => {});\n');
    write("vitest.config.ts", config(70));
  }, { "src/b.test.ts": two }, true);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /fewer test cases/);
  assert.match(result.stdout, /lowered coverage threshold/);
});
