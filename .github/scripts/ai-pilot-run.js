import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { diagnosticLines, eligibleRun, fixTarget, id, inputLimit, loadPilot, outputLimit, planEdits, readDiff, readFindings, reserve, sha, sourcePath } from "./ai-pilot.js";
import { evaluate, github, revision } from "./risk-gate.js";

const notice = (message) => console.log("::notice::" + message);
const writeOutput = (outputPath, key, value) => {
  const line = String(value);
  if (/[\r\n]/.test(line)) throw Error("multiline workflow output");
  return appendFile(outputPath, key + "=" + line + "\n");
};
const bounded = (value, limit) => Buffer.byteLength(JSON.stringify(value)) <= limit;
const json = (value, limit) => typeof value === "string" && Buffer.byteLength(value) <= limit ? JSON.parse(value) : null;
const eligibleJobs = new Set(["lint", "typecheck", "unit", "build"]);
const needsHuman = (pr) => pr.labels?.some(({ name }) => name === "needs-human");
const trailer = /^Record fix ([a-f0-9]{40}) ([a-f0-9]{40})$/;

async function installScanner(temp, fetchImpl, spawnImpl) {
  const binary = join(temp, "ai-pilot-gitleaks");
  const archive = join(temp, "ai-pilot-gitleaks.tar.gz");
  const response = await fetchImpl("https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz", {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return false;
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !==
      "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb") return false;
  await writeFile(archive, bytes);
  const unpack = spawnImpl("/usr/bin/tar", ["-xOzf", archive, "gitleaks"], {
    env: { HOME: temp }, maxBuffer: 64 * 1024 * 1024, timeout: 10_000,
  });
  if (unpack.status !== 0) return false;
  await writeFile(binary, unpack.stdout, { mode: 0o700 });
  return binary;
}

export async function scanPilotInput(value, { temp, fetchImpl = fetch, spawnImpl = spawnSync, install = installScanner }) {
  const binary = await install(temp, fetchImpl, spawnImpl);
  if (!binary) return false;
  const config = join(temp, "ai-pilot-gitleaks.toml");
  await writeFile(config, "[extend]\nuseDefault = true\n");
  const result = spawnImpl(binary, ["stdin", "--config", config, "--ignore-gitleaks-allow", "--no-color", "--redact"], {
    cwd: temp, env: { HOME: temp }, input: JSON.stringify(value), maxBuffer: 64 * 1024, timeout: 10_000,
  });
  return result.status === 0;
}

async function liveInput(api, env) {
  const pilot = loadPilot(env.AI_PILOT, Date.now());
  if (!pilot) return notice("AI pilot is disabled, expired, or configured incorrectly.");
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8"));
  const upstream = event.workflow_run;
  const number = upstream?.pull_requests?.[0]?.number;
  const grant = pilot.prs.find((entry) => entry.number === number);
  if (env.GITHUB_EVENT_NAME !== "workflow_run" || env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_RUN_ATTEMPT !== "1" || event.action !== "completed" ||
      !grant || !id(upstream?.id) || !id(event.repository?.id)) return notice("AI pilot skipped an ineligible event.");
  const [run, workflow, pr, repository, main] = await Promise.all([
    api.read("/actions/runs/" + upstream.id), api.read("/actions/workflows/ci.yml"),
    api.read("/pulls/" + number), api.read(""), api.read("/git/ref/heads/main"),
  ]);
  if (run.id !== upstream.id || pr.number !== number || repository.default_branch !== "main" ||
      repository.id !== event.repository.id || main.object?.sha !== pr.base?.sha ||
      !eligibleRun(upstream, workflow.id, pr, repository.id, grant.author) ||
      !eligibleRun(run, workflow.id, pr, repository.id, grant.author)) {
    return notice("AI pilot could not verify the current same-repository CI revision.");
  }
  if (!id(pr.changed_files) || pr.changed_files > 40) return notice("PR diff is outside the AI pilot limits.");
  const files = await api.pages("/pulls/" + number + "/files", 1, { truncate: true });
  const diff = files && readDiff(pr, files);
  if (!diff) return notice("PR diff is incomplete or outside the AI pilot limits.");
  const check = await api.read("/pulls/" + number);
  if (check.head?.sha !== pr.head.sha || check.base?.sha !== pr.base.sha || check.state !== "open" || check.draft !== false) {
    return notice("PR changed while collecting its diff.");
  }
  return { grant, pilot, pr, repository, run, files, diff };
}

async function history(api, input, runId) {
  const title = "AI pilot PR " + input.pr.number;
  const workflow = await api.read("/actions/workflows/ai-review.yml");
  if (!id(workflow.id) || workflow.path !== ".github/workflows/ai-review.yml") throw Error("workflow identity");
  const runs = await api.pages("/actions/workflows/" + workflow.id + "/runs?event=workflow_run&created=" +
    encodeURIComponent(">=" + new Date(input.pilot.start).toISOString()), 10, { key: "workflow_runs" });
  if (runs.length >= 1000 || !runs.some((run) => String(run.id) === runId && run.display_title === title)) {
    throw Error("current run is missing");
  }
  const relevant = runs.filter((run) => run.display_title === title && String(run.id) !== runId &&
    !(run.run_attempt === 1 && ["queued", "pending", "requested"].includes(run.status)));
  return Promise.all(relevant.map(async (run) => {
    if (!id(run.id) || run.workflow_id !== workflow.id || run.path !== workflow.path ||
        run.event !== "workflow_run" || run.repository?.id !== input.repository.id ||
        run.head_branch !== "main" || run.status !== "completed") return { run, jobs: null };
    const jobs = await api.pages("/actions/runs/" + run.id + "/jobs?filter=all", 2, { key: "jobs" });
    return { run, jobs: jobs.length || run.conclusion === "cancelled" ? jobs : null };
  }));
}

async function collect(api, input, { env, out, scan }) {
  const { grant, pr, diff, run } = input;
  if (!await scan(diff)) return notice("AI pilot skipped data that could not pass secret scanning.");
  const ledger = await history(api, input, env.GITHUB_RUN_ID);
  const review = reserve(ledger, "AI pilot PR " + pr.number, "review", pr.head.sha);
  await out("head", pr.head.sha);
  await out("autofix", Boolean(grant.branch && grant.branch === pr.head.ref));
  await out("failed", run.conclusion === "failure");
  if (review !== "allow") return notice("AI review skipped by the review-attempt policy.");
  await out("prompt", JSON.stringify(diff));
  await out("review", true);
}

function plainFinding(text) {
  return text.replace(/[\u0000-\u001f\u007f_+/-]|[^\p{L}\p{N}\s.,:;!?()'"]/gu, (character) => {
    const code = character.codePointAt(0);
    if (code < 32 || code === 127) return " ";
    if ("_+/-".includes(character)) return "\\" + character;
    return "&#" + code + ";";
  });
}

async function report(api, input, { env, out, scan }) {
  const findings = readFindings(json(env.MODEL_OUTPUT, outputLimit), input.files);
  if (!findings || !await scan(findings)) return notice("AI review output could not be verified.");
  if (!findings.length) return notice("AI review returned no findings.");
  const { pr } = input;
  const live = await api.read("/pulls/" + pr.number);
  if (live.state !== "open" || live.draft !== false || live.head?.sha !== pr.head.sha ||
      live.head?.repo?.id !== input.repository.id || live.base?.sha !== pr.base.sha) {
    return notice("The pull request changed before review publication.");
  }
  await api.request("/pulls/" + pr.number + "/reviews", "POST", {
    commit_id: pr.head.sha,
    event: "COMMENT",
    body: "Advisory AI review for this revision. The maintainer and required checks decide whether it can merge.",
    comments: findings.map(({ path, line, severity, message }) => ({
      path, line, side: "RIGHT", body: (severity === "blocking" ? "Blocking finding. " : "") + plainFinding(message),
    })),
  });
  await out("blocking", findings.some(({ severity }) => severity === "blocking"));
  await out("findings", JSON.stringify(findings));
}

function chain(ledger) {
  return ledger.flatMap(({ jobs }) => (jobs ?? []).flatMap((job) => (job.steps ?? []).flatMap((step) => {
    const match = trailer.exec(step.name);
    return match && step.conclusion === "success" ? [{ parent: match[1], head: match[2] }] : [];
  })));
}

async function fixContext(api, input, runId) {
  const { grant, pr, repository } = input;
  if (!grant.branch || pr.head.ref !== grant.branch || needsHuman(pr)) {
    return notice("This branch is outside autofix authorization or needs maintainer attention.");
  }
  const ledger = await history(api, input, runId);
  if (ledger.some(({ jobs }) => !jobs) || !fixTarget(grant, pr, chain(ledger))) {
    return notice("Autofix could not verify its branch authorization and commit history.");
  }
  const live = await revision(api, pr.number);
  if (!live || live.pr.head.sha !== pr.head.sha || live.baseSha !== pr.base.sha) return notice("Autofix revision is stale.");
  const { current, matches } = await evaluate(api, live, repository);
  return { current, matches, ledger };
}

async function sources(api, input) {
  const candidates = input.files.filter((file) => file.status === "modified" && sourcePath(file.filename));
  if (candidates.length === 0 || candidates.length > 4) return new Map();
  const commit = await api.read("/git/commits/" + input.pr.head.sha);
  if (commit.sha !== input.pr.head.sha || !sha.test(commit.tree?.sha)) throw Error("commit identity");
  const tree = await api.read("/git/trees/" + commit.tree.sha + "?recursive=1");
  if (tree.truncated !== false || tree.sha !== commit.tree.sha) throw Error("tree identity");
  const result = new Map();
  for (const { filename } of candidates) {
    const entry = tree.tree.find((item) => item.path === filename);
    if (entry?.mode !== "100644" || entry.type !== "blob" || !sha.test(entry.sha) || entry.size > 24 * 1024) continue;
    const blob = await api.read("/git/blobs/" + entry.sha);
    if (blob.sha !== entry.sha || blob.size !== entry.size || blob.encoding !== "base64") throw Error("blob identity");
    const bytes = Buffer.from(blob.content, "base64");
    if (bytes.length !== blob.size) throw Error("blob length");
    const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (content.includes("\0")) continue;
    result.set(filename, { mode: entry.mode, content });
  }
  return result;
}

async function failureEvidence(job, { env, fetchImpl }) {
  const endpoint = "https://api.github.com/repos/" + env.GITHUB_REPOSITORY + "/actions/jobs/" + job.id + "/logs";
  const signal = AbortSignal.timeout(10_000);
  const link = await fetchImpl(endpoint, { redirect: "manual", signal, headers: { Authorization: "Bearer " + env.GH_TOKEN } });
  let diagnostics = [];
  if (link.status === 302 && link.headers.has("location")) {
    const url = new URL(link.headers.get("location"));
    if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
        /(?:\.blob\.core\.windows\.net|\.actions\.githubusercontent\.com)$/.test(url.hostname)) {
      const log = await fetchImpl(url, { signal, redirect: "error", headers: { Range: "bytes=-65536" } });
      if (log.ok && log.body) {
        const reader = log.body.getReader();
        const chunks = [];
        let length = 0;
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) {
              diagnostics = diagnosticLines(Buffer.concat(chunks).toString("utf8"));
              break;
            }
            length += value.length;
            if (length > 65_536) break;
            chunks.push(value);
          }
        } finally {
          await reader.cancel();
        }
      }
    }
  }
  return { job: job.name, diagnostics };
}

async function prepareFix(api, input, runtime) {
  const { env, out, scan } = runtime;
  const { pr, run } = input;
  const ctx = await fixContext(api, input, env.GITHUB_RUN_ID);
  if (!ctx) return;
  const findings = env.REVIEW_FINDINGS ? readFindings(json(env.REVIEW_FINDINGS, outputLimit), input.files) : null;
  const failedJobs = run.conclusion === "failure" ?
    (await api.pages("/actions/runs/" + run.id + "/jobs", 1, { key: "jobs" }))
      .filter((job) => id(job.id) && job.run_id === run.id && job.conclusion === "failure" && eligibleJobs.has(job.name)) : [];
  const blocking = findings?.filter((finding) => finding.severity === "blocking") ?? [];
  if (!failedJobs.length && !blocking.length) return notice("This revision has no eligible failure or blocking review finding.");
  const decision = reserve(ctx.ledger, "AI pilot PR " + pr.number, "fix", pr.head.sha);
  if (ctx.matches.length || decision === "unknown" || decision === "exhausted") {
    await out("escalate", true);
    return notice("Autofix requires maintainer attention.");
  }
  if (decision !== "allow") return notice("An autofix attempt already reserved this revision.");
  const failed = await Promise.all(failedJobs.slice(0, 4).map(async (job) => {
    try {
      return await failureEvidence(job, runtime);
    } catch {
      return { job: job.name, diagnostics: [] };
    }
  }));
  if (!blocking.length && !failed.some(({ diagnostics }) => diagnostics.length > 0)) {
    await out("escalate", true);
    return notice("Autofix could not read a supported CI diagnostic.");
  }
  const files = [...await sources(api, input)].map(([path, { content }]) => ({ path, content }));
  const evidence = { failed, blocking, files, diff: input.diff };
  if (!files.length || !bounded(evidence, inputLimit) || !await scan(evidence)) {
    await out("escalate", true);
    return notice("Autofix evidence is unavailable, oversized or failed secret scanning.");
  }
  await out("prompt", JSON.stringify(evidence));
  await out("fix", true);
}

async function escalate(api, input) {
  const { pr, grant } = input;
  if (!grant.branch || grant.branch !== pr.head.ref || needsHuman(pr)) return;
  await api.request("/issues/" + pr.number + "/labels", "POST", { labels: ["needs-human"] });
  await api.request("/issues/" + pr.number + "/comments", "POST", {
    body: "The AI pilot stopped on this revision and needs maintainer attention. See the protected workflow run for the reason.",
  });
}

async function pushFix(api, input, { env, fetchImpl, out, scan }) {
  const ctx = await fixContext(api, input, env.GITHUB_RUN_ID);
  if (!ctx || ctx.matches.length) return notice("Autofix write authorization is no longer valid.");
  const changes = planEdits(json(env.MODEL_OUTPUT, outputLimit), await sources(api, input));
  if (!changes || !await scan(changes.map(({ contents }) => Buffer.from(contents, "base64").toString("utf8")))) {
    await out("escalate", true);
    return notice("Autofix patch did not pass publication checks.");
  }
  const { pr } = input;
  const live = await revision(api, pr.number);
  if (!live || live.pr.head.ref !== pr.head.ref || live.pr.head.sha !== pr.head.sha ||
      live.baseSha !== pr.base.sha || live.pr.draft !== false || live.pr.auto_merge !== null || needsHuman(live.pr) ||
      !fixTarget(input.grant, live.pr, chain(ctx.ledger)) ||
      (await evaluate(api, live, input.repository)).matches.length) return notice("Autofix write was canceled because the revision or risk changed.");
  const response = await fetchImpl("https://api.github.com/graphql", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { Authorization: "Bearer " + env.APP_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify({
      query: "mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }",
      variables: { input: {
        branch: { repositoryNameWithOwner: env.GITHUB_REPOSITORY, branchName: pr.head.ref },
        expectedHeadOid: pr.head.sha,
        message: { headline: "fix: address CI findings" },
        fileChanges: { additions: changes },
      } },
    }),
  });
  const result = await response.json();
  const next = result.data?.createCommitOnBranch?.commit?.oid;
  if (!response.ok || result.errors?.length || !sha.test(next)) {
    await out("escalate", true);
    return notice("Autofix did not verify a commit. No write will be retried on this revision.");
  }
  await out("parent", pr.head.sha);
  await out("head", next);
}

export async function runPilot(mode, {
  env = process.env, fetchImpl = fetch, scan = (value) => scanPilotInput(value, { temp: env.RUNNER_TEMP, fetchImpl }),
} = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? "") || !env.GH_TOKEN) throw Error("GitHub identity");
  const api = github(env.GITHUB_REPOSITORY, env.GH_TOKEN, fetchImpl);
  const input = await liveInput(api, env);
  if (!input) return;
  const runtime = { env, fetchImpl, scan, out: (key, value) => writeOutput(env.GITHUB_OUTPUT, key, value) };
  if (mode === "collect") await collect(api, input, runtime);
  if (mode === "report" && input.pr.head.sha === env.EXPECTED_HEAD) await report(api, input, runtime);
  if (mode === "fix" && input.pr.head.sha === env.EXPECTED_HEAD) await prepareFix(api, input, runtime);
  if (mode === "push" && input.pr.head.sha === env.EXPECTED_HEAD && env.APP_TOKEN) await pushFix(api, input, runtime);
  if (mode === "escalate" && input.pr.head.sha === env.EXPECTED_HEAD) await escalate(api, input);
}

if (import.meta.main) {
  try {
    await runPilot(process.argv[2]);
  } catch {
    // PR data, GitHub responses and provider outputs may contain secrets.
    console.error("::error::The AI pilot could not verify its inputs or complete the operation.");
    process.exitCode = 1;
  }
}
