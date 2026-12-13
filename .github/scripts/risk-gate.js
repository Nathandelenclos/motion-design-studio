import { createHash } from "node:crypto";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import timers from "node:timers/promises";

const APPROVAL_LABEL = "human-approved";
const REVIEWED_REVISION = /^risk-gate-approve ([0-9a-f]{40}) ([0-9a-f]{40})$/;
const REAPPROVE_BASE = "Review the current base, post the reviewed SHAs, then remove and re-add human-approved.";
const WORKFLOW_PATH = ".github/workflows/risk-gate.yml";
const BASE_REF = "main";
const SHA = /^[0-9a-f]{40}$/;
const MERGE_POLL_DELAYS_MS = [0, 1_000, 2_000, 4_000, 8_000];
const MERGE_VERIFICATION_BUDGET_MS = 240_000;
const COUNT = (value) => Number.isSafeInteger(value) && value >= 0;
const ID = (value) => COUNT(value) && value > 0;
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const paths = [
  ["workflows", /^\.github\//i],
  ["agent-tooling", /(?:^|\/)\.(?:lefthook|claude|codex|agents|grace)\//i],
  ["agent-tooling", /(?:^|\/)(?:\.mcp\.json|AGENTS(?:\.override)?\.md|CLAUDE\.md|\.?lefthook[^/]*\.(?:ya?ml|toml|jsonc?))$/i],
  ["agent-tooling", /(?:^|\/)(?:\.?mise(?:\.[^/]+)?\.toml$|\.?mise\/|\.tool-versions$)/i],
  ["runs-code", /^src\/(?:agent-bridge\/|render\/(?:infrastructure|interface)\/)/i],
  ["provider-keys", /^src\/(?:(?:narration|music|sound-effects|assistant)\/infrastructure\/|catalog\/compose\.ts$|.*(?:key|secret|credential))/i],
  ["project-format", /^src\/project\/(?:domain|infrastructure)\//i],
  ["test-lint-config", /(?:^|\/)biome\.json[^/]*$/i],
  ["test-lint-config", /^(?:tsconfig[^/]*\.json|(?:vitest|playwright)\.config\.[^/]+|\.dependency-cruiser\.cjs|scripts\/lint-architecture\.js|commitlint\.config\.[^/]+|\.gitleaks[^/]*|osv-scanner\.toml)$/i],
  ["release-install", /^(?:cliff\.toml|\.npmrc|pnpm-workspace\.yaml|\.node-version|tsdown\.config\.[^/]+|\.pnpmfile\.cjs)$/i],
];
const MAX_FILES = 3_000;
const MAX_COMMITS = 250;
const TEST_FILE = /^(?!test\/architecture\/fixtures\/).*\.(?:test|spec)\.[cm]?[jt]sx?$/;
const DEPENDENCIES = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]);
const DESCRIPTIVE_FIELDS = new Set(["description", "keywords", "homepage", "bugs", "author", "contributors", "repository", "funding"]);
const FILE_STATES = new Set(["added", "removed", "modified", "renamed", "copied", "changed", "unchanged"]);

class UnverifiedInput extends Error {}
class StaleBase extends Error {}

function requireInput(condition, message) {
  if (!condition) throw new UnverifiedInput(message);
}

export function effectiveSquash(metadata, pr) {
  const preview = metadata?.pullRequest;
  requireInput(
    metadata?.squashMergeAllowed === true &&
      metadata.squashMergeCommitTitle === "PR_TITLE" &&
      metadata.squashMergeCommitMessage === "PR_BODY" && metadata.mergeQueue === null &&
      typeof pr.title === "string" && pr.title.length > 0 && (pr.body === null || typeof pr.body === "string") &&
      object(preview) && preview.number === pr.number && preview.headRefOid === pr.head?.sha && preview.baseRefName === pr.base?.ref &&
      preview.title === pr.title && preview.body === (pr.body ?? "") &&
      typeof preview.viewerMergeHeadlineText === "string" && preview.viewerMergeHeadlineText.trim().length > 0 &&
      typeof preview.viewerMergeBodyText === "string",
    "Could not verify squash defaults or preview.",
  );
  const title = preview.viewerMergeHeadlineText;
  const body = preview.viewerMergeBodyText;
  if (pr.auto_merge === null) return [title, body];
  const request = pr.auto_merge;
  requireInput(
    request?.merge_method === "squash" &&
      (request.commit_title === null || (typeof request.commit_title === "string" && request.commit_title.trim().length > 0)) &&
      (request.commit_message === null || typeof request.commit_message === "string"),
    "Could not verify squash overrides.",
  );
  return [request.commit_title ?? title, request.commit_message ?? body];
}

export function snapshot(pr, repository, baseSha, mergeSha, squashMetadata) {
  requireInput(
    ID(pr.number) && ID(repository.id) && repository.default_branch === BASE_REF &&
      repository.owner?.type === "User" && ID(repository.owner.id) &&
      pr.base?.repo?.id === repository.id && pr.base?.ref === BASE_REF &&
      SHA.test(pr.head?.sha) && ID(pr.head?.repo?.id) &&
      SHA.test(baseSha) && SHA.test(mergeSha) &&
      typeof pr.title === "string" && (pr.body === null || typeof pr.body === "string") &&
      Array.isArray(pr.labels) && pr.labels.every((label) => typeof label?.name === "string" && ID(label.id)),
    "Could not verify pull request metadata.",
  );
  return {
    number: pr.number,
    repositoryId: repository.id,
    ownerId: repository.owner.id,
    headSha: pr.head.sha,
    headRepositoryId: pr.head.repo.id,
    baseRef: pr.base.ref,
    baseSha,
    mergeSha,
    title: pr.title,
    body: pr.body,
    squash: effectiveSquash(squashMetadata, pr),
    autoMerge: pr.auto_merge === null ? null : [pr.auto_merge.commit_title, pr.auto_merge.commit_message],
    hasLabel: pr.labels.some((label) => label.name === APPROVAL_LABEL),
  };
}

export function patchAdditions(file) {
  if (typeof file.patch !== "string" || !file.patch) return null;
  let before;
  let after;
  let deletions = 0;
  const additions = [];
  for (const line of file.patch.replace(/\n$/, "").split("\n")) {
    if (line === "\\ No newline at end of file") continue;
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk && (before === undefined || (before === 0 && after === 0))) {
      before = Number(hunk[1] ?? 1);
      after = Number(hunk[2] ?? 1);
    } else if (line.startsWith("+") && after > 0) {
      after -= 1;
      additions.push(line.slice(1));
    } else if (line.startsWith("-") && before > 0) {
      before -= 1;
      deletions += 1;
    } else if (line.startsWith(" ") && before > 0 && after > 0) {
      before -= 1;
      after -= 1;
    } else {
      return null;
    }
  }
  return before === 0 && after === 0 && additions.length === file.additions && deletions === file.deletions
    ? additions
    : null;
}

function npmUpdate(input) {
  const { pr, repository, commits, files, unreadable = [] } = input;
  return unreadable.length === 0 && pr.user?.login === "dependabot[bot]" && pr.head.repo?.id === repository.id &&
    pr.head.ref?.startsWith("dependabot/npm_and_yarn/") &&
    files.every(({ filename, status }) => ["package.json", "pnpm-lock.yaml"].includes(filename) && status === "modified") &&
    commits.length > 0 && commits.some(({ sha }) => sha === pr.head.sha) &&
    new Set(commits.map(({ sha }) => sha)).size === commits.length &&
    commits.every(({ author, committer, commit }) => {
      if (author?.login !== "dependabot[bot]" || committer?.login !== "dependabot[bot]" ||
          commit.verification?.verified !== true) return false;
      // Dependabot writes this document into the signed commit message.
      const metadata = commit.message.match(/^---\r?\nupdated-dependencies:\r?\n([\s\S]*?)^\.\.\.\r?$/m);
      if (!metadata) return false;
      const dependencies = metadata[1].split(/^- dependency-name: /m);
      return dependencies.length > 1 && dependencies[0] === "" && dependencies.slice(1).every((entry) => {
        const types = [...entry.matchAll(/^  update-type: (\S+)\r?$/gm)];
        return types.length === 1 && /^version-update:semver-(minor|patch)$/.test(types[0][1]);
      });
    });
}

function lockfileSettings(lockfile) {
  // For a signed bump, only resolution entries and the root importer's dependency maps may change.
  return lockfile
    .replace(/^(?:packages|snapshots):(?:\n(?: |$)[^\n]*)*/gm, "")
    .replace(/^importers:\n(?:\n)*  \.:\n(?:(?:    (?:devDependencies|dependencies|optionalDependencies):\n)(?:      [^\n]*\n)*)+/m, "")
    .trimEnd();
}

const breaking = (title, body) => /^[^:\r\n]+!:/u.test(title) || /^BREAKING(?: |-)CHANGE:/m.test(body);

export function classify(input) {
  const { pr, squash, commits, files, manifests, lockfiles, unreadable = [] } = input;
  const exception = npmUpdate(input);
  const matches = new Map();
  const add = (rule, evidence) => matches.set(JSON.stringify([rule, evidence]), [rule, evidence]);
  for (const list of unreadable) add("unreadable-input", list);
  for (const file of files) {
    const { filename, previous_filename: previous, status, additions, deletions } = file;
    requireInput(
      typeof filename === "string" && filename.length > 0 && FILE_STATES.has(status) &&
        COUNT(additions) && COUNT(deletions) &&
        (!["copied", "renamed"].includes(status) || (typeof previous === "string" && previous.length > 0)),
      "Incomplete file change data.",
    );
    const affected = previous ? [filename, previous] : [filename];
    for (const path of affected) {
      for (const [rule, pattern] of paths) if (pattern.test(path)) add(rule, path);
    }
    if ((status === "removed" && TEST_FILE.test(filename)) ||
        (status === "renamed" && TEST_FILE.test(previous) && !TEST_FILE.test(filename))) {
      add("test-deletion", previous ?? filename);
    }

    const lines = patchAdditions(file);
    const unchanged = additions === 0 && deletions === 0;
    if (lines === null && !(unchanged && (status === "renamed" || !affected.some((path) => /^src\//i.test(path))))) {
      add("unreadable-input", filename);
    }
    if (lines?.some((line) => /\b(?:child_process|execa|worker_threads)\b/.test(line))) add("runs-code", filename);
    if (lines?.some((line) => /@napi-rs\/keyring|\bprocess\.env[^\n]*(?:KEY|TOKEN|SECRET)/.test(line))) {
      add("provider-keys", filename);
    }

    const manifestPath = affected.find((path) => path.toLowerCase() === "package.json");
    if (manifestPath) {
      if (status !== "modified" || filename !== "package.json") {
        add("release-install", manifestPath);
      } else {
        requireInput(manifests?.every(object) && manifests.length === 2, "Incomplete package change data.");
        const [before, after] = manifests;
        for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
          if (JSON.stringify(before[key]) === JSON.stringify(after[key]) || DESCRIPTIVE_FIELDS.has(key)) continue;
          if (DEPENDENCIES.has(key)) {
            if (!exception) add("dependencies", "package.json:" + key);
          } else {
            add(key === "scripts" ? "test-lint-config" : "release-install", "package.json:" + key);
          }
        }
        // A mode-only change or an unexplained patch to the manifest is also a tooling change.
        if (lines === null) add("release-install", "package.json");
      }
    }
    const lockfilePath = affected.find((path) => path.toLowerCase() === "pnpm-lock.yaml");
    if (lockfilePath &&
        !(exception && lines && lockfiles?.length === 2 &&
          lockfiles.every((lockfile) => /^lockfileVersion: /m.test(lockfile)) &&
          lockfileSettings(lockfiles[0]) === lockfileSettings(lockfiles[1]))) {
      add("release-install", lockfilePath);
    }
  }
  if (breaking(pr.title, pr.body ?? "")) add("breaking-change", "pull request");
  if (breaking(...squash)) add("breaking-change", "squash commit");
  for (const { sha, commit } of commits) {
    const newline = commit.message.indexOf("\n");
    const title = newline === -1 ? commit.message : commit.message.slice(0, newline);
    const body = newline === -1 ? "" : commit.message.slice(newline + 1);
    if (breaking(title, body)) add("breaking-change", sha);
  }
  return [...matches.values()].sort(([ar, ap], [br, bp]) => (ar === br ? ap.localeCompare(bp, "en") : ar.localeCompare(br, "en")));
}

export function approvalName(current, latest, matches) {
  const digest = createHash("sha256").update(JSON.stringify([current, latest.id, matches])).digest("hex");
  return "risk-approval-v2-" + current.number + "-" + digest;
}

function ownerLabelFailure(current, latest) {
  if (!current.hasLabel) return "approval-label-missing";
  if (latest?.event !== "labeled") return "latest-label-event-is-not-an-addition";
  if (!ID(latest.id)) return "invalid-label-event-id";
  if (latest.actor?.id !== current.ownerId) return "latest-label-actor-is-not-owner";
}

export function makeApproval(event, current, latest, matches, workflowSha) {
  if (event.action !== "labeled" || event.label?.name !== APPROVAL_LABEL) return { reason: "not-an-approval-label-event" };
  if (event.sender?.type !== "User" || event.sender?.id !== current.ownerId) return { reason: "label-sender-is-not-owner" };
  const labelFailure = ownerLabelFailure(current, latest);
  if (labelFailure) return { reason: labelFailure };
  // The PR event can carry an older base SHA. The owner's reviewed base is checked separately.
  if (workflowSha !== current.baseSha) return { reason: "workflow-base-sha-mismatch" };
  if (!matches.length) return { reason: "no-risk-rules-matched" };
  const pr = event.pull_request;
  if (pr?.number !== current.number) return { reason: "pr-number-mismatch" };
  if (pr.head?.sha !== current.headSha) return { reason: "pr-head-sha-mismatch" };
  if (pr.base?.ref !== current.baseRef) return { reason: "pr-base-ref-mismatch" };
  if (pr.title !== current.title) return { reason: "pr-title-mismatch" };
  if (pr.body !== current.body) return { reason: "pr-body-mismatch" };
  const request = pr.auto_merge;
  if (request !== null || current.autoMerge) {
    if (!current.autoMerge || request?.merge_method !== "squash") return { reason: "auto-merge-request-mismatch" };
    if (request.commit_title !== current.autoMerge[0]) return { reason: "auto-merge-title-mismatch" };
    if (request.commit_message !== current.autoMerge[1]) return { reason: "auto-merge-body-mismatch" };
  }
  return { name: approvalName(current, latest, matches) };
}

export async function hasRecordedApproval(api, current, latest, matches, upload) {
  if (ownerLabelFailure(current, latest) || !matches.length) return false;
  const name = approvalName(current, latest, matches);
  if (upload) requireInput(ID(upload.id) && ID(upload.runId), "Missing owner approval artifact ID or run ID.");
  // The new artifact can be read by ID before it appears in the repository listing.
  const artifacts = upload
    ? [await api.read("/actions/artifacts/" + upload.id)]
    : await api.pages("/actions/artifacts?name=" + name, 20, { key: "artifacts" });
  for (const artifact of artifacts) {
    if (artifact.name !== name || artifact.expired !== false || !ID(artifact.workflow_run?.id)) continue;
    if (upload && (artifact.id !== upload.id || artifact.workflow_run.id !== upload.runId)) continue;
    const run = await api.read("/actions/runs/" + artifact.workflow_run.id);
    // The run API exposes the contributor's head for pull_request_target. GitHub loads the
    // workflow from the default branch and the script binds its checked-out SHA when recording.
    if (run.path === WORKFLOW_PATH && run.event === "pull_request_target" &&
        run.head_sha === current.headSha && run.head_repository?.id === current.headRepositoryId &&
        run.repository?.id === current.repositoryId) {
      return true;
    }
  }
  return false;
}

export function github(repository, token, fetchImpl = fetch) {
  const call = async (path, method, data) => {
    const response = await fetchImpl("https://api.github.com" + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: data && JSON.stringify(data),
    });
    requireInput(response.ok, "GitHub API request failed (" + response.status + ").");
    return response;
  };
  const request = (path, method = "GET", data) => call("/repos/" + repository + path, method, data);
  return {
    read: async (path) => (await request(path)).json(),
    squashMetadata: async (number) => {
      const [owner, name] = repository.split("/");
      const response = await call("/graphql", "POST", {
        query: `query SquashMetadata($owner: String!, $name: String!, $number: Int!) {
          repository(owner: $owner, name: $name) {
            squashMergeAllowed
            squashMergeCommitTitle
            squashMergeCommitMessage
            mergeQueue(branch: "main") { id }
            pullRequest(number: $number) {
              number
              headRefOid
              baseRefName
              title
              body
              viewerMergeHeadlineText(mergeType: SQUASH)
              viewerMergeBodyText(mergeType: SQUASH)
            }
          }
        }`,
        variables: { owner, name, number },
      });
      const payload = await response.json();
      requireInput(object(payload) && (!Object.hasOwn(payload, "errors") ||
        (Array.isArray(payload.errors) && payload.errors.length === 0)), "Could not read GitHub squash metadata.");
      return payload.data?.repository;
    },
    request,
    pages: async (path, limit, { key, truncate = false } = {}) => {
      const results = [];
      for (let page = 1; page <= limit; page += 1) {
        const joiner = path.includes("?") ? "&" : "?";
        const response = await request(path + joiner + "per_page=100&page=" + page);
        const payload = await response.json();
        const items = key ? payload?.[key] : payload;
        requireInput(Array.isArray(items), "Could not read GitHub API list.");
        results.push(...items);
        if (!/rel="next"/.test(response.headers.get("link") ?? "")) return results;
      }
      if (truncate) return null;
      throw new UnverifiedInput("GitHub API list exceeds the readable limit.");
    },
  };
}

export async function revision(api, number, deadline = Date.now() + MERGE_VERIFICATION_BUDGET_MS, expectedBase) {
  const endpoint = "/pulls/" + number;
  const failure = "Could not verify the current test merge commit.";
  const expired = failure + " The run's test merge verification deadline expired.";
  let reason;
  for (const wait of MERGE_POLL_DELAYS_MS) {
    const remaining = deadline - Date.now();
    if (wait && remaining > 0) await timers.setTimeout(Math.min(wait, remaining));
    requireInput(Date.now() < deadline, expired);
    const pr = await api.read(endpoint);
    if (pr.state !== "open" || pr.base?.ref !== BASE_REF) return null;
    requireInput(pr.number === number && SHA.test(pr.head?.sha), "Could not verify pull request revision.");
    requireInput(pr.mergeable !== false, failure + " GitHub reports a merge conflict.");
    if (pr.mergeable !== true || !SHA.test(pr.merge_commit_sha)) {
      reason = pr.mergeable === null ? "GitHub is still computing mergeability." : "GitHub did not supply a valid test merge SHA.";
      continue;
    }

    const baseSha = (await api.read("/git/ref/heads/" + BASE_REF)).object?.sha;
    requireInput(SHA.test(baseSha), "Could not read protected base SHA.");
    if (expectedBase !== undefined && baseSha !== expectedBase) throw new StaleBase();
    const mergeSha = pr.merge_commit_sha;
    const commit = await api.read("/git/commits/" + mergeSha);
    if (commit.sha === mergeSha && commit.parents?.length === 2 &&
        commit.parents[0]?.sha === baseSha && commit.parents[1]?.sha === pr.head.sha) {
      requireInput(Date.now() < deadline, expired);
      return { pr, baseSha, mergeSha };
    }
    reason = "The test merge does not match the live base and head.";
  }
  throw new UnverifiedInput(failure + " " + reason);
}

async function latestLabel(api, number) {
  const events = await api.pages("/issues/" + number + "/events", 20);
  return events.findLast((event) =>
    ["labeled", "unlabeled"].includes(event.event) && event.label?.name === APPROVAL_LABEL) ?? null;
}

async function reviewedRevisionFailure(api, current, latest) {
  const labeledAt = Date.parse(latest.created_at);
  const comments = await api.pages("/issues/" + current.number + "/comments", 20);
  const review = comments.findLast((comment) =>
    comment?.user?.type === "User" && comment.user.id === current.ownerId &&
    comment.created_at === comment.updated_at && Date.parse(comment.created_at) < labeledAt &&
    typeof comment.body === "string" && comment.body.startsWith("risk-gate-approve "));
  const reviewed = REVIEWED_REVISION.exec(review?.body ?? "");
  if (!reviewed) return "reviewed-revision-missing. Post the reviewed SHAs, then remove and re-add human-approved.";
  if (reviewed[1] !== current.baseSha) return "reviewed-base-sha-mismatch. " + REAPPROVE_BASE;
  if (reviewed[2] !== current.headSha) return "reviewed-head-sha-mismatch";
}

async function readManifest(api, revisionSha, file) {
  const { tree } = await api.read("/git/trees/" + revisionSha);
  const entry = tree?.find((item) => item.path === file);
  requireInput(entry?.type === "blob" && entry.mode === "100644" && SHA.test(entry.sha), "Invalid manifest file type.");
  const blob = await api.read("/git/blobs/" + entry.sha);
  requireInput(blob.sha === entry.sha && blob.encoding === "base64" && typeof blob.content === "string",
    "Could not read manifest blob.");
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(blob.content, "base64"));
}

export function verifyReadCounts(pr, files, commits) {
  requireInput(ID(pr.changed_files) && (!files || (
    files.length <= pr.changed_files && new Set(files.map((file) => file?.filename)).size === files.length
  )), "Could not verify the PR file list.");
  requireInput(ID(pr.commits) && (!commits || (
    commits.length <= pr.commits &&
    new Set(commits.map((commit) => commit?.sha)).size === commits.length &&
    commits.every((commit) => SHA.test(commit?.sha) && typeof commit.commit?.message === "string") &&
    (commits.length < pr.commits || commits.some((commit) => commit.sha === pr.head.sha))
  )), "Could not verify the PR commit list.");
  const unreadable = [];
  if (pr.changed_files > MAX_FILES || files?.length !== pr.changed_files) unreadable.push("file list");
  if (pr.commits > MAX_COMMITS || commits?.length !== pr.commits) unreadable.push("commit list");
  return unreadable;
}

export async function evaluate(api, { pr, baseSha, mergeSha }, repository) {
  const current = snapshot(pr, repository, baseSha, mergeSha, await api.squashMetadata(pr.number));
  const endpoint = "/pulls/" + pr.number;
  const files = pr.changed_files > MAX_FILES ? null : await api.pages(endpoint + "/files", 30, { truncate: true });
  const commits = pr.commits > MAX_COMMITS ? null : await api.pages(endpoint + "/commits", 3, { truncate: true });
  const unreadable = verifyReadCounts(pr, files, commits);
  const input = { pr, repository, squash: current.squash, commits: commits ?? [], files: files ?? [], unreadable };
  const manifestChanged = input.files.some(({ filename, status }) => filename === "package.json" && status === "modified");
  if (manifestChanged) {
    input.manifests = [
      JSON.parse(await readManifest(api, baseSha, "package.json")),
      JSON.parse(await readManifest(api, mergeSha, "package.json")),
    ];
  }
  if (npmUpdate(input) && input.files.some(({ filename }) => filename === "pnpm-lock.yaml")) {
    input.lockfiles = [
      await readManifest(api, baseSha, "pnpm-lock.yaml"),
      await readManifest(api, mergeSha, "pnpm-lock.yaml"),
    ];
  }
  const matches = classify(input);
  const latest = current.hasLabel ? await latestLabel(api, pr.number) : null;
  return { current, latest, matches };
}

async function stillCurrent(api, target, deadline, approval) {
  const next = await revision(api, target.pr.number, deadline);
  if (!next || next.baseSha !== target.baseSha || next.mergeSha !== target.mergeSha) return false;
  if (!approval) return true;
  const { current, latest } = approval;
  const repository = await api.read("");
  const metadata = await api.squashMetadata(current.number);
  return JSON.stringify(snapshot(next.pr, repository, next.baseSha, next.mergeSha, metadata)) === JSON.stringify(current) &&
    (!current.hasLabel || (await latestLabel(api, current.number))?.id === latest?.id);
}

async function status(api, mergeSha, state, description, env, sweep) {
  const context = "risk-gate";
  if (sweep) {
    const existing = (await api.read("/commits/" + mergeSha + "/status")).statuses?.find((entry) => entry.context === context);
    if (existing?.state === state && existing.description === description && existing.creator?.login === "github-actions[bot]") {
      return;
    }
  }
  await api.request("/statuses/" + mergeSha, "POST", {
    state, context, description,
    target_url: "https://github.com/" + env.GITHUB_REPOSITORY + "/actions/runs/" + env.GITHUB_RUN_ID,
  });
}

export async function runForPr(api, number, event, env, mode, sweep, deadline = Date.now() + MERGE_VERIFICATION_BUDGET_MS) {
  const publishPending = !sweep && mode === "evaluate";
  const pendingDescription = "Evaluating the current pull request";
  const eventPr = event.pull_request;
  let pendingSha;
  // The trusted event can invalidate a result even when the live PR API is unavailable.
  if (publishPending && eventPr?.number === number && eventPr.base?.ref === BASE_REF &&
      eventPr.base.sha === env.GITHUB_SHA && SHA.test(eventPr.merge_commit_sha)) {
    pendingSha = eventPr.merge_commit_sha;
    await status(api, pendingSha, "pending", pendingDescription, env, false);
  }
  const expectedBase = mode === "verify-approval" ? env.VERIFY_BASE_SHA : env.GITHUB_SHA;
  let target;
  try {
    target = await revision(api, number, deadline, expectedBase);
  } catch (error) {
    if (!(error instanceof StaleBase)) throw error;
    if (mode === "evaluate") console.log("Owner approval unavailable: workflow-base-sha-mismatch. " + REAPPROVE_BASE);
    return false;
  }
  if (!target) return mode !== "verify-approval";
  if (target.baseSha !== expectedBase) return false;
  if (mode === "verify-approval" &&
      (target.pr.head.sha !== env.VERIFY_HEAD_SHA || target.mergeSha !== env.VERIFY_MERGE_SHA)) return false;
  if (publishPending && target.mergeSha !== pendingSha) {
    await status(api, target.mergeSha, "pending", pendingDescription, env, false);
  }
  let evaluation;
  let approved;
  let approvalFailure;
  try {
    evaluation = await evaluate(api, target, await api.read(""));
    const { current, latest, matches } = evaluation;
    if (mode === "evaluate") {
      const { name, reason } = env.GITHUB_RUN_ATTEMPT === "1"
        ? makeApproval(event, current, latest, matches, env.GITHUB_SHA)
        : { reason: "workflow-rerun" };
      const reviewFailure = name ? await reviewedRevisionFailure(api, current, latest) : null;
      if (name && !reviewFailure && await stillCurrent(api, target, deadline, evaluation)) {
        await writeFile(join(env.RUNNER_TEMP, "risk-approval.txt"), name + "\n");
        await appendFile(env.GITHUB_OUTPUT, "approval_name=" + name + "\n");
        return true;
      }
      approvalFailure = reviewFailure ?? reason ?? "approval-snapshot-changed";
    }
    const upload = mode === "publish" ? { id: Number(env.APPROVAL_ARTIFACT_ID), runId: Number(env.GITHUB_RUN_ID) } : undefined;
    approved = await hasRecordedApproval(api, current, latest, matches, upload);
    if (!await stillCurrent(api, target, deadline, evaluation)) {
      if (mode === "evaluate") console.log("Owner approval unavailable: approval-snapshot-changed");
      return false;
    }
  } catch (error) {
    if (mode !== "verify-approval" && await stillCurrent(api, target, deadline)) {
      await status(api, target.mergeSha, "failure", "Could not verify all risk gate inputs", env, sweep);
    }
    throw error;
  }
  if (mode === "verify-approval") return approved;
  const { current, matches } = evaluation;
  const passes = approved || matches.length === 0;
  const description = passes
    ? (approved ? "Owner approval recorded for this revision" : "No risk rules matched")
    : "Awaiting owner approval";
  // A stale event is only a wake-up. Publish the outcome of the live snapshot on its test merge SHA.
  await status(api, current.mergeSha, passes ? "success" : "failure", description, env, sweep);
  if (!passes && mode === "evaluate") console.log("Owner approval unavailable: " + approvalFailure);
  if (matches.length) console.log("PR #" + number + " rules: " + [...new Set(matches.map(([rule]) => rule))].join(", "));
  return passes;
}

export async function verifyApproval(env) {
  const number = Number(env.PR_NUMBER);
  if (!ID(number) || !env.GH_TOKEN || !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? "")) return false;
  try {
    return await runForPr(github(env.GITHUB_REPOSITORY, env.GH_TOKEN), number, {}, env, "verify-approval", false);
  } catch {
    return false;
  }
}

export async function main(env, mode) {
  const deadline = Date.now() + MERGE_VERIFICATION_BUDGET_MS;
  requireInput(["evaluate", "publish"].includes(mode), "Unknown risk gate mode.");
  requireInput(/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY ?? "") && env.GH_TOKEN,
    "Missing GitHub API context.");
  requireInput(/^\d+$/.test(env.GITHUB_RUN_ID ?? ""), "Missing workflow run.");
  const api = github(env.GITHUB_REPOSITORY, env.GH_TOKEN);
  const sweep = ["push", "schedule", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME);
  const event = mode === "evaluate" && !sweep ? JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8")) : {};
  const numbers = sweep
    ? (await api.pages("/pulls?state=open&base=main", 20)).map((pr) => pr.number)
    : [Number(env.PR_NUMBER)];
  for (const number of numbers) {
    requireInput(ID(number), "Invalid pull request number.");
    try {
      if (!await runForPr(api, number, event, env, mode, sweep, deadline)) process.exitCode = 1;
    } catch (error) {
      // Only fixed diagnostics reach the log, never event payloads, response bodies, or request headers.
      const message = error instanceof UnverifiedInput ? error.message : "Could not evaluate pull request.";
      console.error("PR #" + number + ": " + message);
      process.exitCode = 1;
    }
  }
}

if (import.meta.main) {
  try {
    const mode = process.argv[2];
    if (mode === "verify-approval") process.exitCode = (await verifyApproval(process.env)) ? 0 : 1;
    else await main(process.env, mode);
  } catch {
    console.error("Could not start risk gate evaluation.");
    process.exitCode = 1;
  }
}
