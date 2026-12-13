import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  approvalName,
  classify,
  effectiveSquash,
  hasRecordedApproval,
  makeApproval,
  runForPr,
  snapshot,
  verifyApproval,
  verifyReadCounts,
} from "./risk-gate.js";

const head = "1".repeat(40);
const base = "2".repeat(40);
const merge = "3".repeat(40);
const repository = {
  id: 21,
  default_branch: "main",
  owner: { id: 42, type: "User" },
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
const squashMetadata = (subject = pr) => ({
  squashMergeAllowed: true,
  squashMergeCommitTitle: "PR_TITLE",
  squashMergeCommitMessage: "PR_BODY",
  mergeQueue: null,
  pullRequest: {
    number: subject.number,
    headRefOid: subject.head.sha,
    baseRefName: subject.base.ref,
    title: subject.title,
    body: subject.body ?? "",
    viewerMergeHeadlineText: subject.title + " (#12)",
    viewerMergeBodyText: subject.body ?? "",
  },
});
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
      committer: { login: "dependabot[bot]" },
    commit: {
      message: "chore: bump pkg\n\n---\nupdated-dependencies:\n- dependency-name: pkg\n  update-type: version-update:semver-" + type + "\n...\n",
      verification: { verified: true },
    },
  }],
});
const inputs = (files, rest = {}) => ({
  pr,
  repository,
  squash: effectiveSquash(squashMetadata(), pr),
  commits: [commit()],
  files,
  ...rest,
});

for (const [file, rule] of [
  [".github/workflows/ci.yml", "workflows"],
  [".GITHUB/workflows/ci.yml", "workflows"],
  ["src/agent-bridge/worker.ts", "runs-code"],
  ["Src/Agent-Bridge/worker.ts", "runs-code"],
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
  ["Src/Project/Domain/manifest.ts", "project-format"],
  ["src/project/infrastructure/file.ts", "project-format"],
  ...[
    "biome.jsonc", "tsconfig.node.json", "vitest.config.ts", "playwright.config.mjs",
    ".dependency-cruiser.cjs", "scripts/lint-architecture.js", "VITEST.config.ts",
    "src/biome.json", "packages/widget/BIOME.JSONC",
    "commitlint.config.js", ".gitleaks.toml", "osv-scanner.toml",
  ].map(name => [name, "test-lint-config"]),
  ...[
    ".lefthook/pre-commit/check.sh", ".claude/skills/example.md", ".codex/config.toml",
    ".agents/skills/example.md", ".grace/config.json", ".mcp.json", "AGENTS.md", "CLAUDE.md", "mise.toml",
    "lefthook.yml", "lefthook-local.yml", "lefthook-custom.yml", "Lefthook.yml", ".lefthook.yml", "lefthook.yaml",
    "lefthook.toml", "lefthook.json", "lefthook.jsonc", ".config/lefthook.yaml", ".lefthook-local.json",
    ".mise.toml", "mise.local.toml", "Mise.toml", ".config/mise.toml", ".config/mise/config.toml",
    ".mise/config.toml", "mise/config.toml", "packages/widget/.CONFIG/MISE/conf.d/ci.toml", ".tool-versions",
    "src/AGENTS.md", "src/CLAUDE.md", "src/Agents.override.md", ".Claude/skills/example.md",
    "packages/widget/.AGENTS/skills/example.md", ".CODEX/config.toml", ".MCP.json",
  ].map(name => [name, "agent-tooling"]),
  ...[
    "cliff.toml", ".npmrc", "pnpm-workspace.yaml", ".node-version", "pnpm-lock.yaml",
    "tsdown.config.ts", ".pnpmfile.cjs", "TSDOWN.config.ts", "Package.JSON", "PNPM-LOCK.YAML",
  ].map(name => [name, "release-install"]),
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

test("a pure source rename can be classified from its paths", () => {
  const file = changed("src/ui/widget.ts", "", {
    status: "renamed", previous_filename: "src/ui/old.ts", additions: 0, deletions: 0, patch: undefined,
  });
  assert.deepEqual(classify(inputs([file])), []);
});

for (const [description, file] of [
  ["an empty source file", changed("src/ui/empty.ts", "", { status: "added", additions: 0, deletions: 0, patch: undefined })],
  ["a binary source file", changed("src/ui/asset.bin", "", { additions: 0, deletions: 0, patch: undefined })],
  ["a binary source file with a case variant in the path", changed("Src/ui/asset.bin", "", {
    additions: 0, deletions: 0, patch: undefined,
  })],
  ["a missing source patch", changed("src/ui/widget.ts", "", { patch: undefined })],
  ["an incomplete patch hunk", changed("src/ui/widget.ts", "", { patch: "@@ -1,2 +1,2 @@\n-previous\n+next" })],
  ["a patch with missing additions", changed("src/ui/widget.ts", "", { additions: 2 })],
]) {
  test(description + " requires owner approval", () => {
    assert.deepEqual(classify(inputs([file])), [["unreadable-input", file.filename]]);
  });
}

test("rejects a rename without its previous path", () => {
  const file = changed("docs/test.md", "", { status: "renamed" });
  assert.throws(() => classify(inputs([file])), /change data/);
});

test("rejects missing PR metadata", () => {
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

const dependencyFiles = [changed("package.json"), changed("pnpm-lock.yaml")];
const beforeLockfile = "lockfileVersion: '9.0'\n\npackages:\n\n  pkg@1.2.3:\n    resolution: {}\n";
const afterLockfile = beforeLockfile.replace("1.2.3", "1.2.4");
const dependencyData = {
  manifests: [{ dependencies: { pkg: "1.2.3" } }, { dependencies: { pkg: "1.2.4" } }],
  lockfiles: [beforeLockfile, afterLockfile],
};
const botCommit = signed().commits[0];

for (const type of ["minor", "patch"]) {
  test("exempts verified Dependabot npm " + type + " updates", () => {
    assert.deepEqual(classify(inputs(dependencyFiles, { ...signed(type), ...dependencyData })), []);
  });
}

for (const [description, proof] of [
  ["a major update", signed("major")],
  ["a non-npm update", signed("patch", "github_actions")],
  ["an unsigned commit", { ...signed(), commits: [commit()] }],
  ["an unverified bot signature", {
    ...signed(), commits: [{ ...botCommit, commit: { ...botCommit.commit, verification: { verified: false } } }],
  }],
  ["a writer's GitHub-signed squash that preserves bot authorship", {
    ...signed(), commits: [{ ...botCommit, committer: { login: "web-flow" } }],
  }],
  ["a writer's edited commit alongside a verified bot commit", {
    ...signed(), commits: [
      { ...botCommit, sha: base },
      { ...botCommit, committer: { login: "maintainer" } },
    ],
  }],
  ["duplicate commits", { ...signed(), commits: [...signed().commits, commit()] }],
  ["a fork", { ...signed(), pr: { ...signed().pr, head: { ...signed().pr.head, repo: { id: 55 } } } }],
]) {
  test("does not exempt a Dependabot update with " + description, () => {
    assert.deepEqual(classify(inputs(dependencyFiles, { ...proof, ...dependencyData })), [
      ["dependencies", "package.json:dependencies"], ["release-install", "pnpm-lock.yaml"],
    ]);
  });
}

test("a verified Dependabot bump still gates package script changes", () => {
  const [before, after] = dependencyData.manifests;
  assert.ok(classify(inputs(dependencyFiles, {
    ...signed(), ...dependencyData, manifests: [before, { ...after, scripts: { test: "other" } }],
  })).some(([rule]) => rule === "test-lint-config"));
});

test("a verified Dependabot bump still gates lockfile settings changes", () => {
  assert.deepEqual(classify(inputs([changed("pnpm-lock.yaml")], {
    ...signed(), lockfiles: [beforeLockfile, afterLockfile.replace("9.0", "10.0")],
  })), [["release-install", "pnpm-lock.yaml"]]);
});

test("a signed Dependabot commit still gates workflow changes", () => {
  assert.deepEqual(classify(inputs([changed(".github/actions/action.yml")], signed())), [
    ["workflows", ".github/actions/action.yml"],
  ]);
});

test("checks PR metadata for breaking changes", () => {
  for (const change of [{ title: "feat(api)!: break" }, { body: "Notes\n\nBREAKING-CHANGE: break" }]) {
    const revised = { ...pr, ...change };
    assert.deepEqual(classify(inputs([], { pr: revised, squash: effectiveSquash(squashMetadata(revised), revised) })), [
      ["breaking-change", "pull request"], ["breaking-change", "squash commit"],
    ]);
  }
});

test("checks each commit for breaking changes", () => {
  for (const message of ["fix!: break", "fix: routine\r\n\r\nBREAKING CHANGE: break"]) {
    assert.deepEqual(classify(inputs([], { commits: [commit(message)] })), [["breaking-change", head]]);
  }
});

test("checks effective auto-merge overrides for breaking changes", () => {
  const override = { ...pr, auto_merge: { merge_method: "squash", commit_title: "fix!: break", commit_message: "" } };
  assert.deepEqual(classify(inputs([], { pr: override, squash: effectiveSquash(squashMetadata(), override) })), [
    ["breaking-change", "squash commit"],
  ]);
});

test("rejects missing squash overrides", () => {
  assert.throws(() => effectiveSquash(squashMetadata(), { ...pr, auto_merge: { merge_method: "squash" } }), /squash/);
});

test("rejects a blank squash title override", () => {
  for (const title of ["", " \t"]) {
    const subject = { ...pr, auto_merge: { merge_method: "squash", commit_title: title, commit_message: null } };
    assert.throws(() => effectiveSquash(squashMetadata(), subject), /squash overrides/);
  }
});

test("rejects unknown squash defaults", () => {
  assert.throws(() => effectiveSquash({ ...squashMetadata(), squashMergeCommitTitle: "COMMIT_OR_PR_TITLE" }, pr), /squash/);
  assert.throws(() => effectiveSquash({ ...squashMetadata(), squashMergeCommitMessage: undefined }, pr), /squash/);
});

test("rejects a repository with squash merging disabled", () => {
  assert.throws(() => effectiveSquash({ ...squashMetadata(), squashMergeAllowed: false }, pr), /squash/);
});

test("binds the squash preview with a null PR body and no REST merge settings", () => {
  const subject = { ...pr, body: null };
  const metadata = squashMetadata(subject);
  assert.deepEqual(snapshot(subject, repository, base, merge, metadata).squash, ["fix: adjust layout (#12)", ""]);
});

for (const [description, change] of [
  ["another PR number", { number: 13 }],
  ["another head SHA", { headRefOid: base }],
  ["another base branch", { baseRefName: "release" }],
  ["a different PR title", { title: "fix: edited title" }],
  ["a different PR body", { body: "Edited" }],
  ["a blank merge headline", { viewerMergeHeadlineText: " \t" }],
  ["a missing merge body", { viewerMergeBodyText: undefined }],
]) {
  test(`rejects a squash preview with ${description}`, () => {
    const metadata = squashMetadata();
    assert.throws(() => effectiveSquash({ ...metadata, pullRequest: { ...metadata.pullRequest, ...change } }, pr), /squash/);
  });
}

test("rejects an active merge queue that can set a different squash message", () => {
  assert.throws(() => effectiveSquash({ ...squashMetadata(), mergeQueue: { id: "queue" } }, pr), /squash/);
});

const labeled = { id: 123, event: "labeled", actor: { id: 42 }, created_at: pr.updated_at, label };
const ownerApproval = {
  user: { id: 42, type: "User" },
  body: "risk-gate-approve " + base + " " + head,
  created_at: "2026-12-12T11:59:50Z",
  updated_at: "2026-12-12T11:59:50Z",
};
const event = { action: "labeled", label, sender: { id: 42, type: "User" }, pull_request: pr };
const current = snapshot(pr, repository, base, merge, squashMetadata());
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
  assert.deepEqual(makeApproval(event, current, labeled, matches, base), { name });
  assert.deepEqual(makeApproval({ ...event, sender: { id: 7, type: "User" } }, current, labeled, matches, base),
    { reason: "label-sender-is-not-owner" });
  assert.deepEqual(makeApproval(event, current, { ...labeled, event: "unlabeled" }, matches, base),
    { reason: "latest-label-event-is-not-an-addition" });
  assert.deepEqual(makeApproval(event, { ...current, headSha: "4".repeat(40) }, labeled, matches, base),
    { reason: "pr-head-sha-mismatch" });
  assert.deepEqual(makeApproval(event, current, labeled, matches, "4".repeat(40)), { reason: "workflow-base-sha-mismatch" });
});

const artifact = { id: 56, name, expired: false, workflow_run: { id: 55 } };
const approvalApi = { read: async () => run, pages: async () => [artifact] };

test("accepts a record for the reviewed revision", async () => {
  assert.equal(await hasRecordedApproval(approvalApi, current, labeled, matches), true);
});

test("ignores a PR update timestamp when creating and reading an approval", async () => {
  const updated = snapshot({ ...pr, updated_at: "2026-12-12T12:03:00Z" }, repository, base, merge, squashMetadata());
  assert.deepEqual(makeApproval(event, updated, labeled, matches, base), { name });
  assert.equal(await hasRecordedApproval(approvalApi, updated, labeled, matches), true);
});

test("binds the live squash preview when an auto-merge request uses a default title", () => {
  const autoMerge = { merge_method: "squash", commit_title: null, commit_message: "Reviewed override" };
  const subject = { ...pr, auto_merge: autoMerge };
  const evaluated = snapshot(subject, repository, base, merge, squashMetadata());
  assert.deepEqual(evaluated.squash, ["fix: adjust layout (#12)", "Reviewed override"]);
  assert.deepEqual(makeApproval({ ...event, pull_request: subject }, evaluated, labeled, matches, base),
    { name: approvalName(evaluated, labeled, matches) });
  const stale = { ...subject, auto_merge: { ...autoMerge, commit_title: "fix: adjust layout (#12)" } };
  assert.deepEqual(makeApproval({ ...event, pull_request: stale }, evaluated, labeled, matches, base),
    { reason: "auto-merge-title-mismatch" });
});

test("binds the preview body when only the squash title is overridden", () => {
  const subject = { ...pr, auto_merge: { merge_method: "squash", commit_title: "fix: reviewed subject", commit_message: null } };
  const metadata = squashMetadata();
  metadata.pullRequest.viewerMergeBodyText = "GitHub's formatted body";
  assert.deepEqual(effectiveSquash(metadata, subject), ["fix: reviewed subject", "GitHub's formatted body"]);
});

test("uses the squash preview for Dependabot auto-merge without overrides", () => {
  const subject = { ...pr, user: { login: "dependabot[bot]" }, auto_merge: {
    merge_method: "squash", commit_title: null, commit_message: null,
  } };
  assert.deepEqual(effectiveSquash(squashMetadata(), subject), ["fix: adjust layout (#12)", "A description"]);
});

test("rejects a label event with a stale auto-merge body", () => {
  const subject = { ...pr, auto_merge: { merge_method: "squash", commit_title: null, commit_message: "Reviewed body" } };
  const evaluated = snapshot(subject, repository, base, merge, squashMetadata());
  const stale = { ...subject, auto_merge: { ...subject.auto_merge, commit_message: "Earlier body" } };
  assert.deepEqual(makeApproval({ ...event, pull_request: stale }, evaluated, labeled, matches, base),
    { reason: "auto-merge-body-mismatch" });
});

test("rejects changed approval metadata", async () => {
  for (const change of [
    { number: 13 }, { repositoryId: 7 }, { headSha: "4".repeat(40) }, { baseSha: "4".repeat(40) },
    { baseRef: "other" }, { title: "fix: changed" }, { body: "Changed" }, { squash: ["fix!: changed", ""] },
    { hasLabel: false },
  ]) {
    assert.equal(await hasRecordedApproval(approvalApi, { ...current, ...change }, labeled, matches), false);
  }
});

test("rejects a replaced label generation", async () => {
  assert.equal(await hasRecordedApproval(approvalApi, current, { ...labeled, id: 124 }, matches), false);
});

test("rejects a revoked approval", async () => {
  assert.equal(await hasRecordedApproval(approvalApi, current, { ...labeled, event: "unlabeled" }, matches), false);
});

test("rejects changed risk matches", async () => {
  assert.equal(await hasRecordedApproval(approvalApi, current, labeled, [["provider-keys", "src/example.ts"]]), false);
});

for (const [description, change] of [
  ["workflow path", { path: ".github/workflows/untrusted.yml" }],
  ["workflow event", { event: "pull_request" }],
  ["workflow head", { head_sha: base }],
]) {
  test("rejects a record with an unexpected " + description, async () => {
    const untrusted = { ...approvalApi, read: async () => ({ ...run, ...change }) };
    assert.equal(await hasRecordedApproval(untrusted, current, labeled, matches), false);
  });
}

test("rejects duplicate file or commit data and a missing head in a complete list", () => {
  const full = { ...pr, changed_files: 1, commits: 1 };
  const file = changed("docs/readme.md");
  assert.doesNotThrow(() => verifyReadCounts(full, [file], [commit()]));
  assert.throws(() => verifyReadCounts({ ...full, changed_files: 2 }, [file, file], [commit()]), /file list/);
  assert.throws(() => verifyReadCounts({ ...full, commits: 2 }, [file], [commit(), commit()]), /commit list/);
  assert.throws(() => verifyReadCounts(full, [file], [{ ...commit(), sha: base }]), /commit list/);
});

function gateFixture(file, {
  recorded = false,
  changeAfterRead = {},
  changeSquashAfterRead = {},
  subject = pr,
  events = [labeled],
  comments = [ownerApproval],
  approvalArtifact = artifact,
  approvalRun = run,
} = {}) {
  const writes = [];
  let checked = false;
  const api = {
    squashMetadata: async () => {
      const metadata = squashMetadata({ ...subject, ...(checked ? changeAfterRead : {}) });
      return checked ? { ...metadata, pullRequest: { ...metadata.pullRequest, ...changeSquashAfterRead } } : metadata;
    },
    read: async (path) => {
      switch (path) {
        case "/pulls/12":
          return {
            changed_files: 1,
            commits: 1,
            ...subject,
            mergeable: true,
            merge_commit_sha: merge,
            ...(checked ? changeAfterRead : {}),
          };
        case "/git/ref/heads/main":
          return { object: { sha: base } };
        case "/git/commits/" + merge:
          return { sha: merge, parents: [{ sha: base }, { sha: head }] };
        case "/commits/" + merge + "/status":
          return { statuses: [] };
        case "":
          return repository;
        case "/actions/runs/55":
          return approvalRun;
        case "/actions/artifacts/56":
          return approvalArtifact;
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
      if (path === "/issues/12/comments") return comments;
      if (path.startsWith("/actions/artifacts?name=")) {
        return recorded && path.endsWith(approvalArtifact.name) ? [approvalArtifact] : [];
      }
      throw new Error("Missing GitHub API fixture: " + path);
    },
    request: async (path, method, data) => writes.push([path, method, data]),
  };
  return { api, writes };
}

const env = { GITHUB_SHA: base, GITHUB_RUN_ID: "55", GITHUB_REPOSITORY: "owner/repo" };

async function advanceTestMergeWait(t) {
  for (const wait of [1_000, 2_000, 4_000, 8_000]) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(wait);
  }
}

for (const [description, pending] of [
  ["GitHub is still computing mergeability", { mergeable: null, merge_commit_sha: null }],
  ["GitHub still reports a test merge from the previous base", { mergeable: true, merge_commit_sha: "4".repeat(40) }],
]) {
  test("publishes only on the current test merge after " + description, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
    const { api, writes } = gateFixture(changed("docs/readme.md"), { subject: { ...pr, labels: [] } });
    const read = api.read;
    const previousMerge = "4".repeat(40);
    const readTimes = [];
    api.read = async (path) => {
      if (path === "/git/commits/" + previousMerge) {
        return { sha: previousMerge, parents: [{ sha: "5".repeat(40) }, { sha: head }] };
      }
      const result = await read(path);
      if (path !== "/pulls/12") return result;
      readTimes.push(Date.now());
      return readTimes.length < 5 ? { ...result, ...pending } : result;
    };

    const evaluation = runForPr(api, 12, {}, env, "evaluate", false);
    await advanceTestMergeWait(t);

    assert.equal(await evaluation, true);
    assert.deepEqual(readTimes, [0, 1_000, 3_000, 7_000, 15_000, 15_000]);
    assert.deepEqual(writes.map(([path, , data]) => [path, data.state]), [
      ["/statuses/" + merge, "pending"],
      ["/statuses/" + merge, "success"],
    ]);
  });
}

for (const [description, change] of [
  ["mergeability is still unknown", { mergeable: null, merge_commit_sha: null }],
  ["the test merge still has a stale head", { head: { ...pr.head, sha: "5".repeat(40) } }],
]) {
  test("fails closed after the retry window when " + description, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { api, writes } = gateFixture(changed("docs/readme.md"), { subject: { ...pr, labels: [] } });
    const read = api.read;
    let reads = 0;
    api.read = async (path) => {
      const result = await read(path);
      if (path !== "/pulls/12") return result;
      reads += 1;
      return { ...result, ...change };
    };

    const rejected = assert.rejects(runForPr(api, 12, {}, env, "evaluate", false), /Could not verify the current test merge commit/);
    await advanceTestMergeWait(t);

    await rejected;
    assert.equal(reads, 5);
    assert.deepEqual(writes, []);
  });
}

test("fails closed immediately when GitHub reports a merge conflict", async () => {
  const { api, writes } = gateFixture(changed("docs/readme.md"));
  const read = api.read;
  api.read = async (path) => {
    assert.equal(path, "/pulls/12");
    return { ...await read(path), mergeable: false, merge_commit_sha: null };
  };

  await assert.rejects(runForPr(api, 12, {}, env, "evaluate", false), /GitHub reports a merge conflict/);
  assert.deepEqual(writes, []);
});

test("a sweep reports each remaining PR when the shared merge verification deadline expires", async (t) => {
  const { main } = await import("./risk-gate.js");
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const errors = t.mock.method(console, "error", () => {});
  const previousExitCode = process.exitCode;
  t.after(() => { process.exitCode = previousExitCode; });
  const numbers = Array.from({ length: 33 }, (_, index) => index + 1);
  const reads = new Map();
  t.mock.method(globalThis, "fetch", async (input, { method }) => {
    assert.equal(method, "GET");
    const url = new URL(input);
    assert.ok(url.pathname.startsWith("/repos/owner/repo/pulls"));
    if (url.pathname === "/repos/owner/repo/pulls") {
      return Response.json(numbers.map((number) => ({ number })));
    }
    const number = Number(url.pathname.split("/").at(-1));
    reads.set(number, (reads.get(number) ?? 0) + 1);
    return Response.json({ ...pr, number, mergeable: null, merge_commit_sha: null });
  });

  const sweep = main({ ...env, GH_TOKEN: "fake-token", GITHUB_EVENT_NAME: "push" }, "evaluate")
    .then(() => Date.now());
  for (const _ of numbers) await advanceTestMergeWait(t);

  assert.equal(await sweep, 240_000);
  assert.equal(process.exitCode, 1);
  assert.deepEqual([...reads.keys()], numbers.slice(0, 16));
  assert.equal(reads.get(16), 4);
  assert.deepEqual(errors.mock.calls.map(({ arguments: [message] }) => message), numbers.map((number) =>
    "PR #" + number + ": Could not verify the current test merge commit. " +
    (number < 16 ? "GitHub is still computing mergeability." : "The run's test merge verification deadline expired.")));
});

for (const recorded of [true, false]) {
  test(recorded ? "publishes approved status on the verified merge SHA" : "blocks an unrecorded label", async () => {
    const file = changed(".github/workflows/ci.yml");
    const { api, writes } = gateFixture(file, { recorded });
    assert.equal(await runForPr(api, 12, {}, env, "evaluate", false), recorded);
    assert.deepEqual(writes.map(([path, method, data]) => [path, method, data.state]), [
      ["/statuses/" + merge, "POST", "pending"],
      ["/statuses/" + merge, "POST", recorded ? "success" : "failure"],
    ]);
  });
}

test("rechecks PR metadata before publication", async () => {
  const routine = changed("docs/readme.md");
  const stale = gateFixture(routine, { changeAfterRead: { title: "fix!: break" }, subject: { ...pr, labels: [] } });
  assert.equal(await runForPr(stale.api, 12, {}, env, "evaluate", false), false);
  assert.deepEqual(stale.writes.map(([, , data]) => data.state), ["pending"]);
});

test("rechecks the squash preview before publishing on the same SHA", async () => {
  const { api, writes } = gateFixture(changed("docs/readme.md"), {
    changeSquashAfterRead: { viewerMergeBodyText: "Different squash body" },
    subject: { ...pr, labels: [] },
  });
  assert.equal(await runForPr(api, 12, {}, env, "evaluate", false), false);
  assert.deepEqual(writes.map(([, , data]) => data.state), ["pending"]);
});

test("publishes a failure when GitHub cannot supply squash metadata", async () => {
  const { api, writes } = gateFixture(changed("docs/readme.md"), { subject: { ...pr, labels: [] } });
  api.squashMetadata = async () => undefined;
  await assert.rejects(runForPr(api, 12, {}, env, "evaluate", false), /squash defaults or preview/);
  assert.deepEqual(writes.map(([, , data]) => data.state), ["pending", "failure"]);
});

test("publishes a failure when the squash preview becomes unavailable during recheck", async () => {
  const { api, writes } = gateFixture(changed("docs/readme.md"), {
    changeSquashAfterRead: { viewerMergeBodyText: undefined },
    subject: { ...pr, labels: [] },
  });
  await assert.rejects(runForPr(api, 12, {}, env, "evaluate", true), /squash defaults or preview/);
  assert.deepEqual(writes.map(([, , data]) => data.state), ["failure"]);
});

test("marks the event test merge pending before reading the live revision", async () => {
  const { api, writes } = gateFixture(changed("docs/readme.md"));
  api.read = async () => {
    assert.deepEqual(writes.map(([path, , data]) => [path, data.state]), [["/statuses/" + merge, "pending"]]);
    throw new Error("PR API unavailable");
  };
  const eventWithMerge = { ...event, pull_request: { ...pr, merge_commit_sha: merge } };
  await assert.rejects(runForPr(api, 12, eventWithMerge, env, "evaluate", false), /PR API unavailable/);
});

async function approvalFiles(t) {
  const directory = await mkdtemp(join(tmpdir(), "risk-gate-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, "output");
  await writeFile(output, "");
  return { RUNNER_TEMP: directory, GITHUB_OUTPUT: output, GITHUB_RUN_ATTEMPT: "1" };
}

test("records an owner approval when the PR event reports an older base SHA", async (t) => {
  const files = await approvalFiles(t);
  const olderBase = "4".repeat(40);
  const subject = {
    ...pr,
    base: { ...pr.base, sha: olderBase },
    auto_merge: { merge_method: "squash", commit_title: null, commit_message: null },
  };
  const { api } = gateFixture(changed(".github/workflows/ci.yml"), { subject });

  assert.equal(await runForPr(api, 12, { ...event, pull_request: subject }, { ...env, ...files }, "evaluate", false), true);
  const reviewed = snapshot(subject, repository, base, merge, squashMetadata(subject));
  assert.equal(await readFile(files.GITHUB_OUTPUT, "utf8"), "approval_name=" + approvalName(reviewed, labeled, matches) + "\n");
});

const previousBase = "4".repeat(40);
const previousApproval = { ...ownerApproval, body: "risk-gate-approve " + previousBase + " " + head };

test("refuses approval when main moved after the owner reviewed the base", async (t) => {
  const files = await approvalFiles(t);
  const logs = t.mock.method(console, "log", () => {});
  const { api, writes } = gateFixture(changed(".github/workflows/ci.yml"), { comments: [previousApproval] });

  assert.equal(await runForPr(api, 12, event, { ...env, ...files }, "evaluate", false), false);
  assert.equal(await readFile(files.GITHUB_OUTPUT, "utf8"), "");
  assert.equal(writes.at(-1)[2].state, "failure");
  assert.deepEqual(logs.mock.calls.map((call) => call.arguments).filter(([line]) =>
    line.startsWith("Owner approval unavailable")), [[
    "Owner approval unavailable: reviewed-base-sha-mismatch. Review the current base, post the reviewed SHAs, then remove and re-add human-approved.",
  ]]);
});

test("records approval after the owner reviews the new base and re-adds the label", async (t) => {
  const files = await approvalFiles(t);
  const removed = { ...labeled, id: 124, event: "unlabeled", created_at: "2026-12-12T12:01:00Z" };
  const reapplied = { ...labeled, id: 125, created_at: "2026-12-12T12:02:10Z" };
  const newApproval = { ...ownerApproval, created_at: "2026-12-12T12:02:00Z", updated_at: "2026-12-12T12:02:00Z" };
  const { api } = gateFixture(changed(".github/workflows/ci.yml"), {
    events: [labeled, removed, reapplied], comments: [previousApproval, newApproval],
  });
  const relabel = { ...event, pull_request: { ...pr, base: { ...pr.base, sha: previousBase } } };

  assert.equal(await runForPr(api, 12, relabel, { ...env, ...files }, "evaluate", false), true);
  assert.equal(await readFile(files.GITHUB_OUTPUT, "utf8"), "approval_name=" + approvalName(current, reapplied, matches) + "\n");
});

test("records and publishes a repository owner's approval for a fork PR", async (t) => {
  const files = await approvalFiles(t);
  const subject = { ...pr, head: { ...pr.head, repo: { id: 22 } } };
  const reviewed = snapshot(subject, repository, base, merge, squashMetadata(subject));
  const forkApproval = { ...artifact, name: approvalName(reviewed, labeled, matches) };
  const { api, writes } = gateFixture(changed(".github/workflows/ci.yml"), {
    subject, approvalArtifact: forkApproval, approvalRun: { ...run, head_repository: { id: 22 } },
  });

  assert.equal(await runForPr(api, 12, { ...event, pull_request: subject }, { ...env, ...files }, "evaluate", false), true);
  assert.equal(await readFile(files.GITHUB_OUTPUT, "utf8"), "approval_name=" + forkApproval.name + "\n");
  assert.equal(await runForPr(api, 12, {}, { ...env, APPROVAL_ARTIFACT_ID: "56" }, "publish", false), true);
  assert.equal(writes.at(-1)[2].description, "Owner approval recorded for this revision");
});

test("identifies a stale workflow before waiting on a test merge from the old base", async (t) => {
  const logs = t.mock.method(console, "log", () => {});
  const { api, writes } = gateFixture(changed(".github/workflows/ci.yml"));
  const read = api.read;
  api.read = async (path) => {
    if (path === "/git/commits/" + merge) assert.fail("A stale workflow must stop before reading the old merge.");
    return read(path);
  };
  const staleEvent = { ...event, pull_request: { ...pr, base: { ...pr.base, sha: previousBase } } };

  assert.equal(await runForPr(api, 12, staleEvent, { ...env, GITHUB_SHA: previousBase }, "evaluate", false), false);
  assert.deepEqual(writes, []);
  assert.deepEqual(logs.mock.calls.map((call) => call.arguments), [[
    "Owner approval unavailable: workflow-base-sha-mismatch. Review the current base, post the reviewed SHAs, then remove and re-add human-approved.",
  ]]);
});

test("reports the mismatched approval condition without logging the PR body", async (t) => {
  const files = await approvalFiles(t);
  const logs = t.mock.method(console, "log", () => {});
  const { api, writes } = gateFixture(changed(".github/workflows/ci.yml"));
  const stale = { ...event, pull_request: { ...pr, body: "Different description" } };

  assert.equal(await runForPr(api, 12, stale, { ...env, ...files }, "evaluate", false), false);
  assert.deepEqual(logs.mock.calls.map((call) => call.arguments), [
    ["Owner approval unavailable: pr-body-mismatch"],
    ["PR #12 rules: workflows"],
  ]);
  assert.equal(await readFile(files.GITHUB_OUTPUT, "utf8"), "");
  assert.equal(writes.at(-1)[2].state, "failure");
});

test("an earlier evaluation leaves the owner label available to record and publish", async (t) => {
  const files = await approvalFiles(t);
  const subject = { ...pr, labels: [label] };
  const { api, writes } = gateFixture(changed(".github/workflows/ci.yml"), { subject });
  const request = api.request;
  api.request = async (path, method, data) => {
    if (path === "/issues/12/labels/human-approved" && method === "DELETE") subject.labels = [];
    await request(path, method, data);
  };

  const earlierEvent = { action: "synchronize", pull_request: { ...pr, labels: [] } };
  assert.equal(await runForPr(api, 12, earlierEvent, { ...env, ...files }, "evaluate", false), false);
  assert.equal(writes.findLast(([path]) => path === "/statuses/" + merge)[2].description, "Awaiting owner approval");

  assert.equal(await runForPr(api, 12, event, { ...env, ...files }, "evaluate", false), true);
  assert.equal(await readFile(files.GITHUB_OUTPUT, "utf8"), "approval_name=" + name + "\n");
  assert.equal(await readFile(join(files.RUNNER_TEMP, "risk-approval.txt"), "utf8"), name + "\n");

  // The uploaded artifact is readable by ID before the list includes it.
  assert.equal(await runForPr(api, 12, {}, { ...env, APPROVAL_ARTIFACT_ID: "56" }, "publish", false), true);
  assert.equal(writes.at(-1)[0], "/statuses/" + merge);
  assert.equal(writes.at(-1)[2].description, "Owner approval recorded for this revision");
  assert.deepEqual(subject.labels, [label]);
});

for (const [description, approvalArtifact] of [
  ["another run's artifact", { ...artifact, workflow_run: { id: 57 } }],
  ["an artifact for a different revision", { ...artifact, name: approvalName({ ...current, headSha: base }, labeled, matches) }],
]) {
  test("publish rejects " + description, async () => {
    const { api, writes } = gateFixture(changed(".github/workflows/ci.yml"), { approvalArtifact });
    assert.equal(await runForPr(api, 12, {}, { ...env, APPROVAL_ARTIFACT_ID: "56" }, "publish", false), false);
    assert.deepEqual(writes.map(([, , data]) => data.state), ["failure"]);
  });
}

for (const [description, file, subject, evidence] of [
  ["a missing patch", changed("src/missing.ts", "", { patch: null }), pr, "src/missing.ts"],
  ["more than 250 commits", changed("docs/readme.md"), { ...pr, commits: 251 }, "commit list"],
  ["a truncated file list", changed("docs/readme.md"), { ...pr, changed_files: 2 }, "file list"],
  ["more than 3000 files", changed("docs/readme.md"), { ...pr, changed_files: 3_001 }, "file list"],
]) {
  test(description + " blocks until the owner records approval", async (t) => {
    const files = await approvalFiles(t);
    const unapproved = gateFixture(file, { subject });
    assert.equal(await runForPr(unapproved.api, 12, {}, env, "evaluate", false), false);
    assert.deepEqual(unapproved.writes.slice(0, 2).map(([, , data]) => data.state), ["pending", "failure"]);

    const approved = gateFixture(file, { subject });
    const ownerEvent = { ...event, pull_request: subject };
    assert.equal(await runForPr(approved.api, 12, ownerEvent, { ...env, ...files }, "evaluate", false), true);
    const approval = approvalName(current, labeled, [["unreadable-input", evidence]]);
    assert.equal(await readFile(files.GITHUB_OUTPUT, "utf8"), "approval_name=" + approval + "\n");
    assert.equal(await readFile(join(files.RUNNER_TEMP, "risk-approval.txt"), "utf8"), approval + "\n");

    const published = gateFixture(file, { subject, recorded: true, approvalArtifact: { ...artifact, name: approval } });
    assert.equal(await runForPr(published.api, 12, {}, { ...env, APPROVAL_ARTIFACT_ID: "56" }, "publish", false), true);
    assert.equal(published.writes[0][2].state, "success");
  });
}

const reader = { VERIFY_BASE_SHA: base, VERIFY_HEAD_SHA: head, VERIFY_MERGE_SHA: merge };

for (const [description, options, eventChange, envChange, mode] of [
  ["non-owner label actor", { events: [{ ...labeled, actor: { id: 7 } }], recorded: true }, {}, {}, "evaluate"],
  ["expired artifact", { approvalArtifact: { ...artifact, expired: true }, recorded: true }, {}, {}, "verify-approval"],
  ["artifact issued before the reviewed revision was required", {
    approvalArtifact: { ...artifact, name: name.replace("risk-approval-v2-", "risk-approval-v1-") }, recorded: true,
  }, {}, {}, "verify-approval"],
  ["wrong artifact head repository", { approvalRun: { ...run, head_repository: { id: 7 } }, recorded: true }, {}, {}, "verify-approval"],
  ["wrong artifact repository", { approvalRun: { ...run, repository: { id: 7 } }, recorded: true }, {}, {}, "verify-approval"],
  ["non-user label sender", {}, { sender: { ...event.sender, type: "Bot" } }, {}, "evaluate"],
  ["workflow rerun", {}, {}, { GITHUB_RUN_ATTEMPT: "2" }, "evaluate"],
  ["stale workflow base", {}, {}, { GITHUB_SHA: head }, "evaluate"],
  ["missing reviewed revision", { comments: [] }, {}, {}, "evaluate"],
  ["revision declared by a non-owner", { comments: [{ ...ownerApproval, user: { ...ownerApproval.user, id: 7 } }] }, {}, {}, "evaluate"],
  ["reviewed revision on another head", { comments: [{ ...ownerApproval, body: "risk-gate-approve " + base + " " + merge }] }, {}, {}, "evaluate"],
  ["reviewed revision posted after labelling", { comments: [{
    ...ownerApproval, created_at: "2026-12-12T12:00:01Z", updated_at: "2026-12-12T12:00:01Z",
  }] }, {}, {}, "evaluate"],
  ["edited reviewed revision", { comments: [{ ...ownerApproval, updated_at: "2026-12-12T11:59:55Z" }] }, {}, {}, "evaluate"],
]) {
  test("denies approval for " + description + " without producing approval files", async (t) => {
    const files = await approvalFiles(t);
    const { api, writes } = gateFixture(changed(".github/workflows/ci.yml"), options);
    assert.equal(await runForPr(api, 12, { ...event, ...eventChange }, { ...env, ...reader, ...files, ...envChange }, mode, false), false);
    assert.equal(await readFile(files.GITHUB_OUTPUT, "utf8"), "");
    await assert.rejects(access(join(files.RUNNER_TEMP, "risk-approval.txt")), { code: "ENOENT" });
    assert.ok(writes.every(([, , data]) => data?.state !== "success"));
  });
}

test("the test-guard reader requires the exact base, head and test merge and makes no writes", async () => {
  const { api, writes } = gateFixture(changed(".github/workflows/ci.yml"), { recorded: true });
  assert.equal(await runForPr(api, 12, {}, reader, "verify-approval", false), true);
  assert.equal(await runForPr(api, 12, {}, { ...reader, VERIFY_MERGE_SHA: base }, "verify-approval", false), false);
  assert.deepEqual(writes, []);
});


for (const [description, graphqlErrors, approved] of [
  ["finds a valid approval on a later artifact page", {}, true],
  ["refuses an approval when GraphQL returns errors alongside valid-looking data", { errors: [{ message: "Partial response" }] }, false],
]) {
  test(description, async (t) => {
    const { api, writes } = gateFixture(changed(".github/workflows/ci.yml"));
    const pages = [];
    t.mock.method(globalThis, "fetch", async (input, options) => {
      const url = new URL(input);
      if (url.pathname === "/graphql") {
        assert.equal(options.method, "POST");
        assert.deepEqual(JSON.parse(options.body).variables, { owner: "owner", name: "repo", number: 12 });
        return Response.json({ data: { repository: squashMetadata() }, ...graphqlErrors });
      }
      const path = url.pathname.slice("/repos/owner/repo".length);
      if (path === "/actions/artifacts") {
        assert.equal(url.searchParams.get("name"), name);
        pages.push(url.searchParams.get("page"));
        if (pages.length === 1) {
          return Response.json({ artifacts: [{ ...artifact, expired: true }] }, {
            headers: { link: '<https://api.github.com/repos/owner/repo/actions/artifacts?page=2>; rel="next"' },
          });
        }
        return Response.json({ artifacts: [artifact] });
      }
      return Response.json(await (url.searchParams.has("page") ? api.pages(path) : api.read(path)));
    });
    assert.equal(await verifyApproval({ ...env, ...reader, PR_NUMBER: "12", GH_TOKEN: "test-token" }), approved);
    assert.deepEqual(pages, approved ? ["1", "2"] : []);
    assert.deepEqual(writes, []);
  });
}
