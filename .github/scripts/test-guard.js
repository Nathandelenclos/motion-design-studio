// Fails when a change deletes, skips or weakens tests. Usage: node test-guard.js <base-sha> <head-sha>
import { execFileSync } from "node:child_process";
import { verifyApproval } from "./risk-gate.js";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
// Must follow the runners: `include` in vitest.config.ts and the test:architecture and test:ci-scripts scripts.
const RUN_BY_A_RUNNER = /^(src\/.*\.test\.ts|test\/architecture\/[^/]+\.test\.js|\.github\/scripts\/[^/]+\.test\.js)$/;
const FIXTURES = /^test\/architecture\/fixtures\//;
const VITEST_CONFIG = /^vitest\.config\.[cm]?[jt]s$/;
const DISABLED = [
  /(?<![.\w$])(?:it|test|describe|suite|bench|t|ctx|context)(?:\s*\.\s*\w+)*\s*\.\s*(?:skip|only|skipIf|runIf|todo|fails)\b/,
  /(?<![.\w$])(?:it|test|describe|suite)\s*\(\s*(["'`])(?:\\.|(?!\1)[^\\])*\1\s*,\s*\{[^{}]*\b(?:skip|only|todo)\s*:/,
];
const TEST_CASE = /(?<![.\w$])(?:it|test)(?:\s*\.\s*(?:each|for|concurrent|sequential))*\s*[(`]/g;
const THRESHOLD = /\b(lines|functions|branches|statements)\s*:\s*(\d+(?:\.\d+)?)/g;

const [baseSha, headSha] = process.argv.slice(2);
if (![baseSha, headSha].every((sha) => /^[0-9a-f]{40}$/.test(sha ?? ""))) {
  throw new Error("usage: test-guard.js <base-sha> <head-sha>");
}
const base = git("merge-base", baseSha, headSha).trim();

const files = (revision) => git("ls-tree", "-r", "-z", "--name-only", revision).split("\0").filter(Boolean);
// Lines that are commented out neither run nor count.
const read = (revision, path) =>
  git("show", `${revision}:${path}`).replace(/^\s*\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
const isTest = (path) => TEST_FILE.test(path) && !FIXTURES.test(path);
const countCases = (revision, tests) =>
  tests.reduce((total, path) => total + (read(revision, path).match(TEST_CASE)?.length ?? 0), 0);
const thresholds = (revision) => {
  const found = new Map();
  for (const path of files(revision).filter((file) => VITEST_CONFIG.test(file))) {
    for (const [, key, value] of read(revision, path).matchAll(THRESHOLD)) {
      found.set(key, Number(value));
    }
  }
  return found;
};

const problems = [];
const deletedTests = [];

const changes = git("diff", "-M", "--name-status", "-z", base, headSha).split("\0");
for (let index = 0; changes[index]; ) {
  const status = changes[index++];
  const from = changes[index++];
  const to = status.startsWith("R") || status.startsWith("C") ? changes[index++] : from;
  if (!isTest(from)) continue;
  if (status === "D") deletedTests.push(from);
  if (status.startsWith("R") && (!isTest(to) || (RUN_BY_A_RUNNER.test(from) && !RUN_BY_A_RUNNER.test(to)))) {
    problems.push(`test file no longer run: ${from} renamed to ${to}`);
  }
}

for (const path of files(headSha).filter(isTest)) {
  const source = read(headSha, path);
  if (DISABLED.some((pattern) => pattern.test(source))) {
    problems.push(`disabled or focused test: ${path}`);
  }
}

const before = countCases(base, files(base).filter((path) => isTest(path) && !deletedTests.includes(path)));
const after = countCases(headSha, files(headSha).filter(isTest));
if (after < before) problems.push(`fewer test cases: ${before} to ${after}`);

const lowered = thresholds(headSha);
for (const [key, value] of thresholds(base)) {
  if (!(lowered.get(key) >= value)) {
    problems.push(`lowered coverage threshold ${key}: ${value} to ${lowered.get(key) ?? "none"}`);
  }
}

if (problems.length === 0 && deletedTests.length === 0) {
  console.log("test-guard: no deleted, skipped or weakened test.");
} else if (problems.length === 0 && await verifyApproval({
  ...process.env,
  VERIFY_BASE_SHA: baseSha,
  VERIFY_HEAD_SHA: headSha,
})) {
  console.log("test-guard: test file deletion approved by the maintainer.");
} else {
  const diagnostics = [...deletedTests.map((path) => `deleted test file: ${path}`), ...problems];
  console.log(`test-guard failed:\n${diagnostics.join("\n")}\nThe maintainer must approve test file deletions. Restore other weakened tests.`);
  process.exitCode = 1;
}
