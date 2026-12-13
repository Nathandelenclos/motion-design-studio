import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  diagnosticLines, eligibleRun, fixTarget, loadPilot, planEdits, readDiff, readFindings, reserve,
} from "./ai-pilot.js";

const head = "1".repeat(40);
const base = "2".repeat(40);
const later = "3".repeat(40);
const repo = { id: 21, full_name: "owner/repo", default_branch: "main" };
const branch = "autofix/fix-typo";
const path = "src/theme/domain/theme.ts";
const now = Date.parse("2026-12-13T12:00:00Z");
const title = "AI pilot PR 7";
const current = {
  number: 7, state: "open", draft: false, auto_merge: null,
  user: { id: 41, type: "User" }, author_association: "OWNER",
  base: { ref: "main", sha: base, repo }, head: { ref: branch, sha: head, repo },
};
const attached = {
  number: 7, head: { ref: branch, sha: head, repo: { id: repo.id } },
  base: { ref: "main", sha: base, repo: { id: repo.id } },
};
const run = {
  id: 70, workflow_id: 24, path: ".github/workflows/ci.yml", event: "pull_request",
  status: "completed", conclusion: "success", run_attempt: 1, repository: repo,
  head_repository: repo, head_branch: branch, head_sha: head, pull_requests: [attached],
};
const pilotConfig = {
  start: "2026-12-13T00:00:00Z", prs: [{ number: 7, author: 41, branch, head }],
};
const pilot = JSON.stringify(pilotConfig);
const file = {
  filename: path, status: "modified", additions: 1, deletions: 1,
  patch: "@@ -2,2 +2,2 @@\n-first\n+second\n context",
};
const finding = { path, line: 2, severity: "blocking", message: "An invariant is missing." };
const edit = { path, before: "const count = 0;", after: "const count = 1;" };
const blob = "const count = 0;\nexport { count };\n";

describe("pilot configuration and wake-up validation", () => {
  it("expires at fourteen days and rejects duplicate, oversize or unsafe entries", () => {
    assert.equal(loadPilot(pilot, now).prs[0].number, 7);
    assert.equal(loadPilot(pilot, now + 14 * 86400_000), null);
    for (const prs of [
      [pilotConfig.prs[0], pilotConfig.prs[0]],
      Array.from({ length: 11 }, (_, i) => ({ number: i + 1, author: 41 })),
      [{ number: 7, author: 41, branch: "main", head }],
      [{ number: 7, author: 41, branch: "autofix/x/../y", head }],
    ]) assert.equal(loadPilot(JSON.stringify({ ...pilotConfig, prs }), now), null);
  });

  it("accepts an exact same-repository CI completion for an authorized human PR", () => {
    assert.equal(eligibleRun(run, 24, current, repo.id, 41), true);
  });

  it("rejects forks, forged or stale runs, drafts, bots and ambiguous associations", () => {
    for (const candidate of [
      { ...run, path: ".github/workflows/other.yml" },
      { ...run, event: "push" }, { ...run, workflow_id: 25 },
      { ...run, head_repository: { id: 99 } }, { ...run, head_sha: later },
      { ...run, pull_requests: [attached, attached] },
      { ...run, pull_requests: [{ ...attached, base: { ...attached.base, sha: later } }] },
      { ...run, run_attempt: 2 }, { ...run, conclusion: "cancelled" },
    ]) assert.equal(eligibleRun(candidate, 24, current, repo.id, 41), false);
    for (const pr of [
      { ...current, draft: true }, { ...current, user: { id: 41, type: "Bot" } },
      { ...current, head: { ...current.head, repo: { id: 22 } } },
    ]) assert.equal(eligibleRun(run, 24, pr, repo.id, 41), false);
    assert.equal(eligibleRun(run, 24, current, repo.id, 42), false);
  });
});

describe("review and fix validation", () => {
  it("extracts bounded CI diagnostics and omits unrelated log lines", () => {
    const lines = diagnosticLines([
      "2026-12-13T10:00:00Z User controlled output unrelated to a failure",
      "2026-12-13T10:00:01Z src/theme.ts(12,2): error TS1234: expected value",
      "2026-12-13T10:00:02Z ##[error]single error " + "x".repeat(900),
    ].join("\n"));
    assert.deepEqual(lines[0], "src/theme.ts(12,2): error TS1234: expected value");
    assert.equal(lines[1].length, 500);
    assert.equal(diagnosticLines("FAIL test/example.ts\n".repeat(100)).length, 12);
  });
  it("requires complete bounded diff and validates inline coordinates", () => {
    assert.ok(readDiff({ changed_files: 1 }, [file]));
    assert.deepEqual(readFindings({ findings: [finding] }, [file]), [finding]);
    assert.equal(readFindings({ findings: [{ ...finding, line: 1 }] }, [file]), null);
    assert.equal(readFindings({ findings: [null] }, [file]), null);
    assert.equal(readFindings({ findings: [finding, finding] }, [file]), null);
    assert.equal(readDiff({ changed_files: 2 }, [file]), null);
    assert.equal(readDiff({ changed_files: 1 }, [{ ...file, additions: 2 }]), null);
    assert.equal(readDiff({ changed_files: 1 }, [{ ...file, patch: file.patch + "x".repeat(102400) }]), null);
  });

  it("requires the opted-in branch and head or a verified successor", () => {
    const grant = pilotConfig.prs[0];
    assert.equal(fixTarget(grant, current, []), true);
    const next = { ...current, head: { ...current.head, sha: later } };
    const chain = [{ parent: head, head: later }];
    assert.equal(fixTarget(grant, next, chain), true);
    assert.equal(fixTarget(grant, next, []), false);
    assert.equal(fixTarget(grant, { ...current, auto_merge: {} }, []), false);
    assert.equal(fixTarget(grant, { ...current, head: { ...current.head, ref: "other" } }, []), false);
  });

  it("applies unique text replacements to eligible regular source files", () => {
    const sources = new Map([[path, { mode: "100644", content: blob }]]);
    assert.deepEqual(planEdits({ edits: [edit] }, sources), [
      { path, contents: Buffer.from(blob.replace(edit.before, edit.after)).toString("base64") },
    ]);
  });

  it("refuses multiple edits to the same file", () => {
    assert.equal(planEdits({ edits: [edit, edit] }, new Map([[path, { mode: "100644", content: blob }]])), null);
  });

  it("refuses to edit symlinks", () => {
    assert.equal(planEdits({ edits: [edit] }, new Map([[path, { mode: "120000", content: blob }]])), null);
  });

  it("refuses an ambiguous replacement", () => {
    assert.equal(planEdits({ edits: [edit] }, new Map([[path, { mode: "100644", content: blob + blob }]])), null);
  });

  for (const unsafe of [
    ".github/workflows/ci.yml", "src/theme/../foo.ts", "src/theme/theme.spec.ts",
    "src/narration/infrastructure/provider.ts",
  ]) {
    it("refuses an edit to " + unsafe, () => {
      assert.equal(planEdits({ edits: [{ ...edit, path: unsafe }] },
        new Map([[unsafe, { mode: "100644", content: blob }]])), null);
    });
  }

  for (const after of ["import x from 'node:child_process';", "process.env.API_SECRET", ""]) {
    it("refuses a forbidden replacement " + JSON.stringify(after), () => {
      assert.equal(planEdits({ edits: [{ ...edit, after }] }, new Map([[path, { mode: "100644", content: blob }]])), null);
    });
  }

  it("refuses a replacement that creates a secret expression across the edit boundary", () => {
    const unsafeJoin = new Map([[path, { mode: "100644", content: "const key = process.env .API_SECRET;" }]]);
    assert.equal(planEdits({ edits: [{ path, before: "env .", after: "env." }] }, unsafeJoin), null);
  });
});

describe("usage reservations", () => {
  function prior(id, revisions, hasReservation = true) {
    return {
      run: { id, display_title: title, status: "completed" },
      jobs: [{
        steps: hasReservation ? [{ name: "Reserve review " + revisions, started_at: "2026-12-13" }] : [],
      }],
    };
  }

  it("deduplicates revisions and includes canceled invocations that reserved a slot", () => {
    const history = [prior(1, head)];
    assert.equal(reserve(history, title, "review", head), "duplicate");
    assert.equal(reserve(history, title, "review", later), "allow");
    const skipped = prior(2, later);
    skipped.jobs[0].steps[0].conclusion = "skipped";
    assert.equal(reserve([...history, skipped], title, "review", later), "allow");
    assert.equal(reserve([prior(1, head), prior(2, base), prior(3, later), prior(4, "4".repeat(40))],
      title, "review", "5".repeat(40)), "exhausted");
  });

  it("fails closed when the historical PR run is not fully visible", () => {
    assert.equal(reserve([{ ...prior(1, head), jobs: null }], title, "review", later), "unknown");
    const pending = { id: 1, display_title: title, status: "in_progress" };
    assert.equal(reserve([{ run: pending, jobs: [] }], title, "fix", later), "unknown");
    const fixes = [head, base, later].map((sha, i) => ({
      run: { id: i + 1, display_title: title, status: "completed" },
      jobs: [{ steps: [{ name: "Reserve fix " + sha, started_at: "2026-12-13" }] }],
    }));
    assert.equal(reserve(fixes, title, "fix", "4".repeat(40)), "exhausted");
  });
});
