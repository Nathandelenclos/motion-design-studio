import { classify, patchAdditions } from "./risk-gate.js";

export const sha = /^[a-f0-9]{40}$/;
const allowedBranch = /^autofix\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const pilotWindow = 14 * 86400_000;
export const inputLimit = 100 * 1024;
export const outputLimit = 24 * 1024;
export const id = (value) => Number.isSafeInteger(value) && value > 0;
const size = (value) => Buffer.byteLength(JSON.stringify(value));
const hasKeys = (value, keys) => value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

export function loadPilot(raw, now) {
  try {
    const config = JSON.parse(raw);
    const start = Date.parse(config.start);
    if (!Number.isFinite(start) || now < start || now >= start + pilotWindow ||
        !Array.isArray(config.prs) || config.prs.length > 10 ||
        new Set(config.prs.map((pr) => pr.number)).size !== config.prs.length) return null;
    for (const { number, author, branch, head } of config.prs) {
      if (!id(number) || !id(author)) return null;
      if (branch !== undefined || head !== undefined) {
        if (typeof branch !== "string" || branch.length > 80 || !allowedBranch.test(branch) ||
            typeof head !== "string" || !sha.test(head)) return null;
      }
    }
    return { start, prs: config.prs };
  } catch {
    return null;
  }
}

export function eligibleRun(run, workflowId, pr, repo, author) {
  const [attached] = run.pull_requests ?? [];
  return id(run.id) && id(workflowId) && id(repo) && id(author) &&
    run.workflow_id === workflowId && run.path === ".github/workflows/ci.yml" &&
    run.event === "pull_request" && run.run_attempt === 1 && run.status === "completed" &&
    ["success", "failure"].includes(run.conclusion) && run.repository?.id === repo &&
    run.head_repository?.id === repo && run.pull_requests?.length === 1 &&
    pr.state === "open" && pr.draft === false && pr.user?.id === author && pr.user.type === "User" &&
    ["OWNER", "MEMBER", "COLLABORATOR"].includes(pr.author_association) &&
    pr.base?.ref === "main" && pr.base.repo?.id === repo && sha.test(pr.base.sha) &&
    pr.head?.repo?.id === repo && sha.test(pr.head.sha) && sha.test(run.head_sha) &&
    run.head_sha === pr.head.sha && run.head_branch === pr.head.ref && attached?.number === pr.number &&
    attached.head?.repo?.id === repo && attached.head.sha === pr.head.sha && attached.head.ref === pr.head.ref &&
    attached.base?.repo?.id === repo && attached.base.sha === pr.base.sha && attached.base.ref === "main";
}

export function readDiff(pr, files) {
  if (!id(pr.changed_files) || pr.changed_files > 40 || files.length !== pr.changed_files ||
      new Set(files.map((file) => file.filename)).size !== files.length || size(files) > 1024 * 1024) return null;
  let count = 0;
  for (const file of files) {
    if (typeof file.filename !== "string" || !file.filename || file.filename.length > 500 ||
        !Number.isSafeInteger(file.additions) || !Number.isSafeInteger(file.deletions) ||
        file.additions < 0 || file.deletions < 0 || patchAdditions(file) === null) return null;
    count += file.additions + file.deletions;
  }
  const diff = files.map(({ filename, patch }) => ({ path: filename, patch }));
  return count <= 800 && size(diff) <= inputLimit ? diff : null;
}

export function readFindings(output, files) {
  const findings = output?.findings;
  if (!hasKeys(output, ["findings"]) || !Array.isArray(findings) ||
      findings.length > 8 || size(findings) > outputLimit) return null;
  const anchors = new Map(files.map(({ filename, patch }) => {
    const lines = new Set();
    let line = 0;
    for (const row of patch.split("\n")) {
      const start = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
      if (start) line = Number(start[1]);
      else if (row.startsWith("+")) lines.add(line++);
      else if (row.startsWith(" ")) line++;
    }
    return [filename, lines];
  }));
  const seen = new Set();
  for (const finding of findings) {
    if (!hasKeys(finding, ["path", "line", "severity", "message"])) return null;
    const { path, line, severity, message } = finding;
    const key = JSON.stringify([path, line]);
    if (!id(line) || !anchors.get(path)?.has(line) || !["blocking", "advisory"].includes(severity) ||
        typeof message !== "string" || !message.trim() || message.length > 1400 || seen.has(key)) return null;
    seen.add(key);
  }
  return findings.map(({ path, line, severity, message }) => ({ path, line, severity, message }));
}

export function diagnosticLines(log) {
  return log.split(/\r?\n/).map((line) => line.replace(/^\d{4}-\d\d-\d\dT\S+ /, ""))
    .filter((line) => /(?:##\[error\]|\berror TS\d+\b|\b(?:FAIL|AssertionError)\b)/.test(line))
    .slice(-12).map((line) => line.slice(0, 500));
}

export function fixTarget(grant, pr, chain) {
  if (!grant?.branch || !allowedBranch.test(grant.branch) || !sha.test(grant.head) ||
      pr.head?.ref !== grant.branch || pr.auto_merge !== null || !sha.test(pr.head.sha)) return false;
  let current = grant.head;
  for (let index = 0; index <= 3; index += 1) {
    if (current === pr.head.sha) return true;
    const successors = chain.filter(({ parent }) => parent === current);
    if (successors.length !== 1 || !sha.test(successors[0].head)) return false;
    current = successors[0].head;
  }
  return false;
}

export const sourcePath = (path) => typeof path === "string" && path.length <= 240 &&
  /^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:ts|tsx)$/.test(path) &&
  !/(?:^|\/)(?:test|tests|__tests__)(?:\/|\.)/i.test(path);

export function planEdits(output, sources) {
  const edits = output?.edits;
  if (!hasKeys(output, ["edits"]) || !Array.isArray(edits) || edits.length === 0 || edits.length > 4 || size(edits) > outputLimit ||
      edits.some((edit) => !hasKeys(edit, ["path", "before", "after"])) ||
      new Set(edits.map((edit) => edit?.path)).size !== edits.length) return null;
  const changes = [];
  for (const { path, before, after } of edits) {
    const source = sources.get(path);
    if (!sourcePath(path) || source?.mode !== "100644" || typeof before !== "string" || !before ||
        typeof after !== "string" || !after.trim() || after === before ||
        /[\u0000\r]/.test(before + after)) return null;
    const position = source.content.indexOf(before);
    if (position === -1 || position !== source.content.lastIndexOf(before)) return null;
    const next = source.content.slice(0, position) + after + source.content.slice(position + before.length);
    const lines = next.split("\n");
    const risk = classify({
      pr: { title: "fix: apply CI suggestion" }, squash: ["fix: apply CI suggestion", ""], commits: [],
      files: [{ filename: path, status: "modified", additions: lines.length, deletions: 0,
        patch: "@@ -0,0 +1," + lines.length + " @@\n" + lines.map((line) => "+" + line).join("\n") }],
    });
    if (risk.length) return null;
    changes.push({ path, contents: Buffer.from(next).toString("base64") });
  }
  return changes;
}

export function reserve(history, title, kind, head) {
  const seen = [];
  for (const { run, jobs } of history) {
    if (run.display_title !== title) continue;
    if (run.status !== "completed" || !Array.isArray(jobs) ||
        jobs.some((job) => job.steps !== null && !Array.isArray(job.steps))) return "unknown";
    for (const job of jobs) {
      for (const step of job.steps ?? []) {
        const prefix = "Reserve " + kind + " ";
        if (step.name.startsWith(prefix) && step.started_at && step.conclusion !== "skipped") {
          const revision = step.name.slice(prefix.length);
          if (!sha.test(revision)) return "unknown";
          seen.push(revision);
        }
      }
    }
  }
  if (seen.includes(head)) return "duplicate";
  return seen.length >= (kind === "review" ? 4 : 3) ? "exhausted" : "allow";
}
