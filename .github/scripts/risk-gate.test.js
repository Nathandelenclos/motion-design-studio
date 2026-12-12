import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approvalName,
  classify,
  effectiveSquash,
  hasRecordedApproval,
  makeApproval,
  runForPr,
  snapshot,
  verifyReadCounts,
} from "./risk-gate.js";

const head = "1".repeat(40);
const base = "2".repeat(40);
const merge = "3".repeat(40);
const repository = {
  id: 21,
  default_branch: "main",
  owner: { id: 42, type: "User" },
  allow_squash_merge: true,
  squash_merge_commit_title: "PR_TITLE",
  squash_merge_commit_message: "PR_BODY",
};
const label = { name: "human-approved", id: 17 };
const pr = {
  number: 12,
  state: "open",
  title: "fix: adjust layout",
  body: "A description",
  head: { sha: head, ref: "fix/layout", repo: { id: 21 } },
  base: { ref: "main", sha: base, repo: { id: 21 } },
  updated_at: "2026-12-12T12:00:00Z",
  user: { login: "contributor" },
  auto_merge: null,
  labels: [label],
};
const changed = (filename, line = "ordinary change", extra = {}) => ({
  filename,
  status: "modified",
  additions: 1,
  deletions: 1,
  patch: "@@ -1 +1 @@\n-previous\n+" + line,
  ...extra,
});
const commit = (message = "fix: adjust layout") => ({ sha: head, commit: { message } });
const signed = (type = "patch", packageManager = "npm_and_yarn") => ({
  pr: { ...pr, user: { login: "dependabot[bot]" }, head: { ...pr.head, ref: "dependabot/" + packageManager + "/pkg" } },
  commits: [{
    sha: head,
    author: { login: "dependabot[bot]" },
    committer: { login: "web-flow" },
    commit: {
      message: "chore: bump pkg\n\n---\nupdated-dependencies:\n- dependency-name: pkg\n  update-type: version-update:semver-" + type + "\n...\n",
      verification: { verified: true },
    },
  }],
});
const inputs = (files, rest = {}) => ({
  pr,
  repository,
  squash: effectiveSquash(repository, pr),
  commits: [commit()],
  files,
  ...rest,
});

for (const [file, rule] of [
  [".github/workflows/ci.yml", "workflows"],
  ["src/agent-bridge/worker.ts", "runs-code"],
  ["src/render/infrastructure/worker.ts", "runs-code"],
  ["src/render/interface/runs.ts", "runs-code"],
  ["src/catalog/compose.ts", "provider-keys"],
  ["src/shared/apiCredential.ts", "provider-keys"],
  ["src/shared/secret-reader.ts", "provider-keys"],
  ["src/shared/key-store.ts", "provider-keys"],
  ...["narration", "music", "sound-effects", "assistant"].map(name => [
    "src/" + name + "/infrastructure/provider.ts", "provider-keys",
  ]),
  ["src/project/domain/manifest.ts", "project-format"],
  ["src/project/infrastructure/file.ts", "project-format"],
  ...[
    "biome.jsonc", "tsconfig.node.json", "vitest.config.ts", "playwright.config.mjs",
    ".dependency-cruiser.cjs", "scripts/lint-architecture.js", "lefthook.yml",
    "commitlint.config.js", ".gitleaks.toml", "osv-scanner.toml",
  ].map(name => [name, "test-lint-config"]),
  ...["cliff.toml", ".npmrc", "pnpm-workspace.yaml", ".node-version", "pnpm-lock.yaml"].map(name => [
    name, "release-install",
  ]),
]) {
  test(file + " matches " + rule, () => {
    assert.deepEqual(classify(inputs([changed(file)])), [[rule, file]]);
  });
}

test("classifies only added lines and treats patch content as data", () => {
  for (const token of ["child_process", "execa", "worker_threads"]) {
    assert.deepEqual(classify(inputs([changed("scripts/file.js", "'+ " + token)])), [["runs-code", "scripts/file.js"]]);
  }
  for (const key of ["@napi-rs/keyring", "process.env.OPENAI_KEY", "process.env['TOKEN']", "process.env.RENDER_SECRET"]) {
    assert.deepEqual(classify(inputs([changed("src/ui/widget.ts", key)])), [["provider-keys", "src/ui/widget.ts"]]);
  }
  assert.deepEqual(classify(inputs([changed("src/ui/widget.ts", "${{ github.token }}", {
    patch: "@@ -1 +1 @@\n-import execa\n+${{ github.token }}",
  })])), []);
});

test("reviews both names in a rename and catches deleted tests", () => {
  assert.deepEqual(classify(inputs([changed("ci.yml", "", {
    status: "renamed", previous_filename: ".github/workflows/ci.yml",
  })])), [["workflows", ".github/workflows/ci.yml"]]);
  for (const file of [
    changed("test/scene.spec.ts", "", { status: "removed" }),
    changed("src/scene.example.ts", "", { status: "renamed", previous_filename: "src/scene.test.ts" }),
  ]) {
    assert.equal(classify(inputs([file]))[0][0], "test-deletion");
  }
  assert.deepEqual(classify(inputs([changed("docs/adr/0042-example.md")])), []);
});

test("reads every patch hunk in src and detects missing or incomplete input", () => {
  for (const file of [
    changed("src/ui/test.ts", "", { patch: undefined }),
    changed("src/ui/test.ts", "", { patch: "@@ -1,2 +1,2 @@\n-previous\n+next" }),
    changed("src/ui/test.ts", "", { additions: 2 }),
    changed("docs/test.md", "", { status: "renamed" }),
  ]) {
    assert.throws(() => classify(inputs([file])), /change data/);
  }
  assert.throws(() => snapshot({ ...pr, body: undefined }, repository, base, merge), /metadata/);
});

test("gates package scripts, release fields, dependency changes and other tooling", () => {
  const cases = [
    ["scripts", "test-lint-config"], ["publishConfig", "release-install"], ["files", "release-install"],
    ["bin", "release-install"], ["engines", "release-install"], ["packageManager", "release-install"],
    ["dependencies", "dependencies"], ["pnpm", "release-install"], ["overrides", "release-install"],
  ];
  for (const [key, rule] of cases) {
    const file = changed("package.json");
    assert.deepEqual(classify(inputs([file], { manifests: [{}, { [key]: {} }] })), [[rule, "package.json:" + key]]);
  }
});

test("only signed, same-repository Dependabot npm minor and patch changes confined to dependency data are exempt", () => {
  const files = [changed("package.json"), changed("pnpm-lock.yaml")];
  const before = "lockfileVersion: '9.0'\n\npackages:\n\n  pkg@1.2.3:\n    resolution: {}\n";
  const after = before.replace("1.2.3", "1.2.4");
  const manifests = [{ dependencies: { pkg: "1.2.3" } }, { dependencies: { pkg: "1.2.4" } }];
  for (const type of ["minor", "patch"]) {
    assert.deepEqual(classify(inputs(files, { ...signed(type), manifests, lockfiles: [before, after] })), []);
  }
  for (const proof of [
    signed("major"),
    signed("patch", "github_actions"),
    { ...signed(), commits: [commit()] },
    { ...signed(), commits: [...signed().commits, commit()] },
    { ...signed(), pr: { ...signed().pr, head: { ...signed().pr.head, repo: { id: 55 } } } },
  ]) {
    assert.deepEqual(classify(inputs(files, { ...proof, manifests, lockfiles: [before, after] })), [
      ["dependencies", "package.json:dependencies"], ["release-install", "pnpm-lock.yaml"],
    ]);
  }
  assert.ok(classify(inputs(files, {
    ...signed(), manifests: [manifests[0], { ...manifests[1], scripts: { test: "other" } }],
    lockfiles: [before, after],
  })).some(([rule]) => rule === "test-lint-config"));
  assert.deepEqual(classify(inputs([changed("pnpm-lock.yaml")], {
    ...signed(), lockfiles: [before, after.replace("9.0", "10.0")],
  })), [["release-install", "pnpm-lock.yaml"]]);
  assert.deepEqual(classify(inputs([changed(".github/actions/action.yml")], signed())), [
    ["workflows", ".github/actions/action.yml"],
  ]);
});

test("checks PR metadata, each commit, and effective auto-merge overrides", () => {
  for (const change of [{ title: "feat(api)!: break" }, { body: "Notes\n\nBREAKING-CHANGE: break" }]) {
    const revised = { ...pr, ...change };
    assert.deepEqual(classify(inputs([], { pr: revised, squash: effectiveSquash(repository, revised) })), [
      ["breaking-change", "pull request"], ["breaking-change", "squash commit"],
    ]);
  }
  for (const message of ["fix!: break", "fix: routine\r\n\r\nBREAKING CHANGE: break"]) {
    assert.deepEqual(classify(inputs([], { commits: [commit(message)] })), [["breaking-change", head]]);
  }
  const override = { ...pr, auto_merge: { merge_method: "squash", commit_title: "fix!: break", commit_message: "" } };
  assert.deepEqual(classify(inputs([], { pr: override, squash: effectiveSquash(repository, override) })), [
    ["breaking-change", "squash commit"],
  ]);
  assert.throws(() => effectiveSquash(repository, { ...override, auto_merge: { merge_method: "squash" } }), /squash/);
  assert.throws(() => effectiveSquash({ ...repository, squash_merge_commit_title: "COMMIT_OR_PR_TITLE" }, pr), /squash/);
});

const labeled = { id: 123, event: "labeled", actor: { id: 42 }, created_at: pr.updated_at, label };
const event = { action: "labeled", label, sender: { id: 42, type: "User" }, pull_request: pr };
const current = snapshot(pr, repository, base, merge);
const matches = [["workflows", ".github/workflows/ci.yml"]];
const name = approvalName(current, labeled, matches);
const run = {
  path: ".github/workflows/risk-gate.yml",
  event: "pull_request_target",
  head_branch: "fix/layout",
  head_sha: head,
  repository: { id: 21 },
  head_repository: { id: 21 },
};

test("only a current label event by the owner can issue an approval", () => {
  assert.equal(makeApproval(event, current, labeled, matches, base), name);
  assert.equal(makeApproval({ ...event, sender: { id: 7, type: "User" } }, current, labeled, matches, base), null);
  assert.equal(makeApproval(event, current, { ...labeled, event: "unlabeled" }, matches, base), null);
  assert.equal(makeApproval(event, { ...current, headSha: "4".repeat(40) }, labeled, matches, base), null);
  assert.equal(makeApproval(event, current, labeled, matches, "4".repeat(40)), null);
});

test("approval is valid only for the exact snapshot and label generation, from the trusted workflow run", async () => {
  const read = async (path) => path.startsWith("/actions/artifacts?")
    ? { artifacts: [{ name, expired: false, workflow_run: { id: 55 } }] }
    : run;
  assert.equal(await hasRecordedApproval(read, current, labeled, matches), true);
  for (const change of [
    { number: 13 }, { repositoryId: 7 }, { headSha: "4".repeat(40) }, { baseSha: "4".repeat(40) },
    { baseRef: "other" }, { title: "fix: changed" }, { body: "Changed" }, { squash: ["fix!: changed", ""] },
    { updatedAt: "2026-12-12T12:03:00Z" }, { hasLabel: false },
  ]) {
    assert.equal(await hasRecordedApproval(read, { ...current, ...change }, labeled, matches), false);
  }
  assert.equal(await hasRecordedApproval(read, current, { ...labeled, id: 124 }, matches), false);
  assert.equal(await hasRecordedApproval(read, current, { ...labeled, event: "unlabeled" }, matches), false);
  assert.equal(await hasRecordedApproval(read, current, labeled, [["provider-keys", "src/example.ts"]]), false);
  for (const change of [
    { path: ".github/workflows/untrusted.yml" }, { event: "pull_request" }, { head_sha: base },
  ]) {
    const untrusted = async (path) => path.startsWith("/actions/artifacts?") ? read(path) : { ...run, ...change };
    assert.equal(await hasRecordedApproval(untrusted, current, labeled, matches), false);
  }
});

test("rejects pagination gaps, duplicate data, and the 250-commit or 3000-file caps", () => {
  const full = { ...pr, changed_files: 1, commits: 1 };
  const file = changed("docs/readme.md");
  assert.doesNotThrow(() => verifyReadCounts(full, [file], [commit()]));
  assert.throws(() => verifyReadCounts({ ...full, changed_files: 3_001 }, [file], [commit()]), /file list/);
  assert.throws(() => verifyReadCounts(full, [], [commit()]), /file list/);
  assert.throws(() => verifyReadCounts({ ...full, changed_files: 2 }, [file, file], [commit()]), /file list/);
  assert.throws(() => verifyReadCounts({ ...full, commits: 251 }, [file], [commit()]), /commit list/);
  assert.throws(() => verifyReadCounts({ ...full, commits: 2 }, [file], [commit(), commit()]), /commit list/);
  assert.throws(() => verifyReadCounts(full, [file], [{ ...commit(), sha: base }]), /commit list/);
});

function gateFixture(file, { recorded = false, changeAfterRead = {}, subject = pr, events = [labeled] } = {}) {
  const writes = [];
  let checked = false;
  const api = {
    read: async (path) => {
      switch (path) {
        case "/pulls/12":
          return {
            ...subject,
            changed_files: 1,
            commits: 1,
            mergeable: true,
            merge_commit_sha: merge,
            ...(checked ? changeAfterRead : {}),
          };
        case "/git/ref/heads/main":
          return { object: { sha: base } };
        case "/git/commits/" + merge:
          return { sha: merge, parents: [{ sha: base }, { sha: head }] };
        case "":
          return repository;
        case "/actions/artifacts?per_page=100&name=" + name:
          return { artifacts: recorded ? [{ name, expired: false, workflow_run: { id: 55 } }] : [] };
        case "/actions/runs/55":
          return run;
        default:
          throw new Error("Missing GitHub API fixture: " + path);
      }
    },
    pages: async (path) => {
      if (path === "/pulls/12/files") {
        checked = true;
        return [file];
      }
      if (path === "/pulls/12/commits") return [commit()];
      if (path === "/issues/12/events") return events;
      throw new Error("Missing GitHub API fixture: " + path);
    },
    request: async (path, method, data) => writes.push([path, method, data]),
  };
  return { api, writes };
}

const env = { GITHUB_SHA: base, GITHUB_RUN_ID: "55", GITHUB_REPOSITORY: "owner/repo" };

test("publishes on the verified merge SHA and cleans up a mismatched label after blocking", async () => {
  const file = changed(".github/workflows/ci.yml");
  for (const recorded of [true, false]) {
    const { api, writes } = gateFixture(file, { recorded });
    assert.equal(await runForPr(api, 12, {}, env, "evaluate", false), recorded);
    assert.deepEqual(writes.slice(0, 2).map(([path, method, data]) => [path, method, data.state]), [
      ["/statuses/" + merge, "POST", "pending"],
      ["/statuses/" + merge, "POST", recorded ? "success" : "failure"],
    ]);
    assert.deepEqual(writes[2], recorded ? undefined : ["/issues/12/labels/human-approved", "DELETE", undefined]);
  }
});

test("rechecks before publication, and fails closed on unreadable input", async () => {
  const routine = changed("docs/readme.md");
  const stale = gateFixture(routine, { changeAfterRead: { title: "fix!: break" }, subject: { ...pr, labels: [] } });
  assert.equal(await runForPr(stale.api, 12, {}, env, "evaluate", false), false);
  assert.deepEqual(stale.writes.map(([, , data]) => data.state), ["pending"]);

  const incomplete = gateFixture(changed("src/missing.ts", "", { patch: null }));
  await assert.rejects(runForPr(incomplete.api, 12, {}, env, "evaluate", false), /patch change data/);
  assert.deepEqual(incomplete.writes.map(([, , data]) => data.state), ["pending", "failure"]);
});

test("the test-guard reader requires the exact base, head and test merge and makes no writes", async () => {
  const { api, writes } = gateFixture(changed(".github/workflows/ci.yml"), { recorded: true });
  const reader = { VERIFY_BASE_SHA: base, VERIFY_HEAD_SHA: head, VERIFY_MERGE_SHA: merge };
  assert.equal(await runForPr(api, 12, {}, reader, "verify-approval", false), true);
  assert.equal(await runForPr(api, 12, {}, { ...reader, VERIFY_MERGE_SHA: base }, "verify-approval", false), false);
  assert.deepEqual(writes, []);
});
