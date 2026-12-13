import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { runPilot, scanPilotInput } from "./ai-pilot-run.js";

const head = "1".repeat(40);
const base = "2".repeat(40);
const successor = "3".repeat(40);
const merge = "4".repeat(40);
const tree = "5".repeat(40);
const blob = "6".repeat(40);
const path = "src/theme/domain/theme.ts";
const branch = "autofix/fix-theme";
const source = "export const count = 0;\n";
const prText = "Diff data: $() `quotes` \\ backslash; :::";
const files = [{
  filename: path, status: "modified", additions: 1, deletions: 1,
  patch: "@@ -1 +1 @@\n-" + source.trimEnd() + "\n+" + prText,
}];
const repository = { id: 21, owner: { id: 41, type: "User" }, default_branch: "main" };
const pr = {
  number: 7, state: "open", draft: false, auto_merge: null, mergeable: true, merge_commit_sha: merge,
  labels: [], title: "fix: use a valid count", body: null, changed_files: 1, commits: 1,
  user: { id: 41, type: "User" }, author_association: "OWNER",
  base: { ref: "main", sha: base, repo: repository }, head: { ref: branch, sha: head, repo: repository },
};
const run = {
  id: 70, workflow_id: 24, path: ".github/workflows/ci.yml", event: "pull_request",
  status: "completed", conclusion: "success", run_attempt: 1, repository,
  head_repository: repository, head_branch: branch, head_sha: head, pull_requests: [pr],
};
const protectedPath = ".github/workflows/ai-review.yml";
const currentRun = { id: 71, display_title: "AI pilot PR 7" };
const cancelledRun = {
  ...currentRun, id: 69, repository, path: protectedPath, workflow_id: 25,
  event: "workflow_run", head_branch: "main", status: "completed", conclusion: "cancelled",
};
const edits = { edits: [{ path, before: "count = 0", after: "count = 1" }] };
const findings = { findings: [{ path, line: 1, severity: "blocking", message: "Invalid count." }] };

async function fixture(t, options = {}) {
  const temp = await mkdtemp(join(tmpdir(), "mds-ai-pilot-test-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const event = join(temp, "event.json");
  const output = join(temp, "output");
  const ciRun = { ...run, conclusion: options.ciConclusion ?? run.conclusion };
  await writeFile(event, JSON.stringify({
    action: "completed", repository, workflow_run: options.eventRun ?? ciRun,
  }));
  await writeFile(output, "");
  const env = {
    AI_PILOT: JSON.stringify({
      start: new Date(Date.now() - 3_600_000).toISOString(),
      prs: [{ number: pr.number, author: pr.user.id, branch, head }],
    }),
    GITHUB_EVENT_PATH: event, GITHUB_EVENT_NAME: "workflow_run", GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: String(currentRun.id), GITHUB_REPOSITORY: "owner/repo",
    GITHUB_OUTPUT: output, RUNNER_TEMP: temp, GH_TOKEN: "fixture-read", APP_TOKEN: "fixture-write",
    EXPECTED_HEAD: head, MODEL_OUTPUT: JSON.stringify(edits), REVIEW_FINDINGS: JSON.stringify(findings),
    ...options.env,
  };
  const writes = [];
  const calls = [];
  let prReads = 0;
  let scans = 0;
  const fetchImpl = async (target, request = {}) => {
    const { pathname, searchParams, hostname } = new URL(target);
    calls.push({ hostname, pathname, request });
    if (hostname === "fixture.blob.core.windows.net") {
      assert.equal(request.headers.Authorization, undefined);
      assert.equal(request.headers.Range, "bytes=-65536");
      return new Response("2026-12-13T10:00:00Z src/theme.ts(12,2): error TS1234: " + prText);
    }
    assert.equal(hostname, "api.github.com");
    const data = request.body ? JSON.parse(request.body) : null;
    if (pathname === "/graphql" && data.query.startsWith("mutation")) {
      writes.push({ pathname, data, authorization: request.headers.Authorization });
      return Response.json(options.commitResponse ?? { data: { createCommitOnBranch: { commit: { oid: successor } } } });
    }
    if (pathname === "/graphql") {
      return Response.json({ data: { repository: {
        squashMergeAllowed: true, squashMergeCommitTitle: "PR_TITLE",
        squashMergeCommitMessage: "PR_BODY", mergeQueue: null,
        pullRequest: {
          number: pr.number, headRefOid: head, baseRefName: "main", title: pr.title, body: "",
          viewerMergeHeadlineText: pr.title, viewerMergeBodyText: "",
        },
      } } });
    }
    const route = pathname.replace(/^\/repos\/owner\/repo/, "");
    switch (route) {
      case "": return Response.json(repository);
      case "/git/ref/heads/main": return Response.json({ object: { sha: base } });
      case "/actions/workflows/ci.yml": return Response.json({ id: 24 });
      case "/actions/workflows/ai-review.yml": return Response.json({ id: 25, path: protectedPath });
      case "/actions/workflows/25/runs":
        return Response.json({ workflow_runs: [...(options.previousRuns ?? []), currentRun] });
      case "/actions/runs/69/jobs":
        assert.equal(searchParams.get("filter"), "all");
        return Response.json({ jobs: options.previousJobs ?? [] });
      case "/actions/runs/70": return Response.json(ciRun);
      case "/actions/runs/70/jobs":
        return Response.json({ jobs: [{ id: 700, run_id: 70, conclusion: "failure", name: "typecheck" }] });
      case "/actions/jobs/700/logs":
        assert.equal(request.headers.Authorization, "Bearer fixture-read");
        return Response.redirect(options.logUrl ?? "https://fixture.blob.core.windows.net/jobs/700", 302);
      case "/pulls/7": return Response.json(options.prAt?.(++prReads) ?? pr);
      case "/pulls/7/files": return Response.json(options.files ?? files);
      case "/pulls/7/commits": return Response.json([{ sha: head, commit: { message: pr.title } }]);
      case "/git/commits/" + merge:
        return Response.json({ sha: merge, parents: [{ sha: base }, { sha: head }] });
      case "/git/commits/" + head: return Response.json({ sha: head, tree: { sha: tree } });
      case "/git/trees/" + tree:
        return Response.json({ sha: tree, truncated: false, tree: [
          { path, sha: blob, size: Buffer.byteLength(source), mode: "100644", type: "blob" },
        ] });
      case "/git/blobs/" + blob:
        return Response.json({ sha: blob, size: Buffer.byteLength(source), encoding: "base64",
          content: Buffer.from(source).toString("base64") });
      case "/pulls/7/reviews":
      case "/issues/7/labels":
      case "/issues/7/comments":
        writes.push({ pathname, data, authorization: request.headers.Authorization });
        return Response.json({}, { status: 201 });
      default: assert.fail("Unexpected GitHub route: " + route);
    }
  };
  const scan = (value) => {
    scans++;
    return scanPilotInput(value, {
      temp, install: async () => join(temp, "fixture-gitleaks"), spawnImpl: (program, args, settings) => {
        options.inspectScan?.({ program, args, settings });
        return { status: options.scanStatus ?? 0 };
      },
    });
  };
  return {
    calls, writes, scans: () => scans,
    run: async (mode) => {
      await runPilot(mode, { env, fetchImpl, scan });
      return Object.fromEntries((await readFile(output, "utf8")).trimEnd().split("\n")
        .filter(Boolean).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
    },
  };
}

describe("privileged AI pilot", () => {
  it("refuses a fork before scanning, publishing or proposing a fix", async (t) => {
    const f = await fixture(t, { eventRun: { ...run, head_repository: { id: 99 } } });
    assert.deepEqual(await f.run("collect"), {});
    assert.equal(f.scans(), 0);
    assert.deepEqual(f.writes, []);
  });

  it("refuses a rerun before contacting GitHub", async (t) => {
    const f = await fixture(t, { env: { GITHUB_RUN_ATTEMPT: "2" } });
    assert.deepEqual(await f.run("collect"), {});
    assert.deepEqual(f.calls, []);
  });

  it("gates the provider jobs themselves on the original workflow attempt", async () => {
    for (const [file, job] of [["ai-review.yml", "review"], ["autofix.yml", "propose"]]) {
      const yaml = await readFile(new URL("../workflows/" + file, import.meta.url), "utf8");
      const jobDefinition = yaml.split("\n  " + job + ":\n")[1]?.split(/\n {2}[a-z-]+:\n/)[0];
      assert.match(jobDefinition ?? "", /\n    if: github\.run_attempt == '1' && /);
      assert.doesNotMatch(jobDefinition, /--bare/);
      assert.match(jobDefinition, /--disallowedTools '\*'/);
    }
  });

  it("allows a present PR through when a prior run was cancelled before it started jobs", async (t) => {
    const f = await fixture(t, { previousRuns: [cancelledRun] });
    assert.equal((await f.run("collect")).review, "true");
  });

  it("refuses to infer an unused slot from a successful run with an unavailable job list", async (t) => {
    const f = await fixture(t, { previousRuns: [{ ...cancelledRun, conclusion: "success" }] });
    assert.equal((await f.run("collect")).review, undefined);
  });

  it("counts a reservation recorded by a cancelled run", async (t) => {
    const f = await fixture(t, { previousRuns: [cancelledRun], previousJobs: [{
      steps: [{ name: "Reserve review " + head, started_at: "2026-12-13T10:00:00Z", conclusion: "cancelled" }],
    }] });
    assert.equal((await f.run("collect")).review, undefined);
  });

  it("puts PR text only in scanner stdin and the model prompt output", async (t) => {
    const f = await fixture(t, { inspectScan: ({ program, args, settings }) => {
      assert.match(program, /fixture-gitleaks$/);
      assert.deepEqual(args, [
        "stdin", "--config", join(settings.cwd, "ai-pilot-gitleaks.toml"), "--ignore-gitleaks-allow", "--no-color", "--redact",
      ]);
      assert.ok(!settings.shell);
      assert.ok(!Object.hasOwn(settings.env, "APP_TOKEN"));
      assert.ok(!Object.hasOwn(settings.env, "GH_TOKEN"));
      assert.deepEqual(JSON.parse(settings.input), [{ path, patch: files[0].patch }]);
    } });
    const output = await f.run("collect");
    assert.deepEqual(JSON.parse(output.prompt), [{ path, patch: files[0].patch }]);
    assert.deepEqual({ ...output, prompt: undefined }, {
      head, eligible: "true", failed: "false", prompt: undefined, review: "true",
    });
    assert.ok(f.calls.every(({ request }) => !request.body?.includes(prText)));
    assert.deepEqual(f.writes, []);
  });

  it("emits no prompt when the scanner fails", async (t) => {
    const f = await fixture(t, { scanStatus: 2 });
    assert.deepEqual(await f.run("collect"), {});
    assert.equal(f.scans(), 1);
    assert.deepEqual(f.writes, []);
  });

  it("publishes only a comment anchored to the verified PR revision", async (t) => {
    const f = await fixture(t, { env: { MODEL_OUTPUT: JSON.stringify(findings) } });
    assert.equal((await f.run("report")).blocking, "true");
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].data.event, "COMMENT");
    assert.equal(f.writes[0].data.commit_id, head);
    assert.equal(f.writes[0].data.comments[0].path, path);
  });

  it("passes only approved sources and validated findings into the fix prompt", async (t) => {
    const f = await fixture(t);
    const output = await f.run("fix");
    assert.equal(output.fix, "true");
    const prompt = JSON.parse(output.prompt);
    assert.deepEqual(prompt.files, [{ path, content: source }]);
    assert.deepEqual(prompt.blocking, findings.findings);
    assert.deepEqual(f.writes, []);
  });

  it("uses a failed CI job's diagnostics as prompt data without forwarding the GitHub token", async (t) => {
    const f = await fixture(t, { ciConclusion: "failure", env: { REVIEW_FINDINGS: "" } });
    const output = await f.run("fix");
    assert.equal(output.fix, "true");
    assert.deepEqual(JSON.parse(output.prompt).failed, [
      { job: "typecheck", diagnostics: ["src/theme.ts(12,2): error TS1234: " + prText] },
    ]);
  });

  it("does not fetch an unexpected log destination or send its data to the model", async (t) => {
    const f = await fixture(t, {
      ciConclusion: "failure", env: { REVIEW_FINDINGS: "" }, logUrl: "https://example.invalid/log",
    });
    assert.deepEqual(await f.run("fix"), { escalate: "true" });
    assert.ok(f.calls.every(({ hostname }) => hostname === "api.github.com"));
    assert.equal(f.scans(), 0);
    assert.deepEqual(f.writes, []);
  });

  it("does not mutate a retired or unauthorized source branch", async (t) => {
    const f = await fixture(t, { prAt: () => ({ ...pr, head: { ...pr.head, ref: "main" } }) });
    assert.deepEqual(await f.run("push"), {});
    assert.deepEqual(f.writes, []);
  });

  it("does not mutate a PR that changes its branch during the final verification", async (t) => {
    const f = await fixture(t, { prAt: (read) => read >= 4 ? { ...pr, head: { ...pr.head, ref: "autofix/new-name" } } : pr });
    assert.deepEqual(await f.run("push"), {});
    assert.deepEqual(f.writes, []);
  });

  it("does not mutate the PR when the proposed patch fails secret scanning", async (t) => {
    const f = await fixture(t, { scanStatus: 1 });
    assert.equal((await f.run("push")).escalate, "true");
    assert.deepEqual(f.writes, []);
  });

  it("binds the commit write to the authorized branch and expected head", async (t) => {
    const f = await fixture(t);
    assert.deepEqual(await f.run("push"), { parent: head, head: successor });
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].pathname, "/graphql");
    assert.equal(f.writes[0].authorization, "Bearer fixture-write");
    const { input } = f.writes[0].data.variables;
    assert.deepEqual(input.branch, { repositoryNameWithOwner: "owner/repo", branchName: branch });
    assert.equal(input.expectedHeadOid, head);
    assert.deepEqual(Object.keys(input.fileChanges), ["additions"]);
    assert.equal(input.fileChanges.additions[0].path, path);
    assert.equal(Buffer.from(input.fileChanges.additions[0].contents, "base64").toString(), "export const count = 1;\n");
    assert.ok(f.calls.filter(({ pathname }) => pathname !== "/graphql")
      .every(({ request }) => request.headers.Authorization === "Bearer fixture-read"));
  });

  it("does not retry or report a new head after GitHub rejects the conditional write", async (t) => {
    const f = await fixture(t, { commitResponse: { errors: [{ message: "The branch head changed." }] } });
    assert.deepEqual(await f.run("push"), { escalate: "true" });
    assert.equal(f.writes.length, 1);
  });

  it("escalates on the authorized PR using the comment token", async (t) => {
    const f = await fixture(t);
    await f.run("escalate");
    assert.deepEqual(f.writes.map(({ pathname }) => pathname), ["/repos/owner/repo/issues/7/labels", "/repos/owner/repo/issues/7/comments"]);
    assert.deepEqual(f.writes[0].data, { labels: ["needs-human"] });
    assert.ok(f.writes.every(({ authorization }) => authorization === "Bearer fixture-read"));
  });
});

describe("secret scanner", () => {
  it("rejects a downloaded archive with a different digest before spawning a process", async (t) => {
    const temp = await mkdtemp(join(tmpdir(), "mds-ai-scanner-test-"));
    t.after(() => rm(temp, { recursive: true, force: true }));
    assert.equal(await scanPilotInput("fixture input", {
      temp, fetchImpl: async () => new Response("unexpected archive bytes"),
      spawnImpl: () => assert.fail("An unverified archive must never reach a process"),
    }), false);
  });
});
