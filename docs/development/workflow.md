# Delivery workflow

This is the target workflow. Rollout status is tracked in the "Workflow" issues (tickets labelled `Workflow`).

A human approves two things: the plan of a ticket and the acceptance of an ADR. Everything after plan approval runs without a human, up to the published release, except for the risky changes listed in [Risk gate](#risk-gate).

## Stages

| Stage | Who | Output | Gate |
| --- | --- | --- | --- |
| Ticket | Maintainer or contributor | GitHub issue (mirrored on the maintainer's Kaneo board) | Acceptance criteria are verifiable |
| Plan | Agent | Plan comment on the ticket | Maintainer approves it, wave by wave |
| ADR | Agent | `docs/adr/NNNN-*.md` with status `Proposed` | Maintainer accepts it |
| Implementation | Agent, in its own worktree | Commits on a short-lived branch | Tests green, Grace review recorded |
| Pull request | Agent | PR with auto-merge enabled | Conventional title, template filled |
| Review and fixes | CI agents | Review comments, fix commits | No blocking finding left, all threads resolved |
| Merge | GitHub auto-merge | One squash commit on `main` | Required checks green on a branch up to date with `main` |
| Release | CI | Git tag, GitHub Release, npm package with provenance | Pre-release verification green |

### Ticket

- One ticket, one problem. Sections: context, need, acceptance criteria, out of scope, depends on, touched areas.
- "Depends on" and "Touched areas" let the orchestrator group tickets into waves. See [parallel delivery](parallel-delivery.md).
- Target size: one PR of about 400 changed lines at most. Split larger tickets before planning.

### Plan

The agent reads the ticket, prepares the Grace talents it touches, then writes the plan as the first comment on the ticket:

- outcome and scope, with explicit exclusions;
- steps;
- touched files and areas;
- tests to write and checks to run;
- whether an ADR is needed (new dependency, new pattern, data model change);
- whether the change hits the risk gate.

Plans of a wave are submitted together. Approval is recorded on each ticket (who, when). No code is written before approval.

### ADR

Write an ADR only for a durable decision that is costly to undo. One decision per ADR. Format and lifecycle: [docs/adr/README.md](../adr/README.md). An accepted ADR is never rewritten; a new ADR supersedes it.

### Implementation

- Branch from `main` in a dedicated git worktree. Branch name: `<type>/<short-slug>`, for example `feat/elevenlabs-voice`. Branches live less than two days.
- Tests come with the code, first when possible. Locally, run targeted tests only; integration and end-to-end suites run in CI.
- Git hooks run with lefthook: Biome and gitleaks on pre-commit, commitlint (`@commitlint/config-conventional`) on commit messages.
- A draft PR may be opened before the Grace review; record Grace validation before marking it ready, and check that the diff matches the approved plan.

### Pull request

- Use a Conventional Commits title. The effective squash commit message determines the version bump.
- Body: what, why, impact, tests, risks, and `Closes #<issue>`.
- The agent enables auto-merge (`gh pr merge --auto --squash`) right after opening the PR, once `risk-gate` is required after the dry run of [ADR-0004](../adr/0004-merge-pull-requests-autonomously-behind-a-risk-gate.md). Until then, only the maintainer starts a merge, by merging a reviewed pull request or enabling auto-merge on it; agents do not enable auto-merge themselves. During rollout, `dependabot-auto-merge` may merge a verified Dependabot npm minor or patch update only after required checks pass and only if GitHub enforces the verified head SHA at merge time (the auto-merge request carries the expected head commit). Otherwise, the maintainer merges it.

### Autonomous review, fixes and merge

| Step | Mechanism |
| --- | --- |
| Review | `ai-review` job (`anthropics/claude-code-action`): inline comments; the job fails when a blocking finding remains |
| Fix | `autofix` workflow, triggered by a failed CI run or a blocking review. It reads failures and comments, pushes a fix, replies to and resolves the threads. It pushes through the Claude GitHub App so that CI runs again |
| Merge | Auto-merge once the branch is up to date with `main`, required checks pass and all conversations are resolved ([ADR-0004](../adr/0004-merge-pull-requests-autonomously-behind-a-risk-gate.md), [ADR-0005](../adr/0005-require-up-to-date-branches-with-auto-merge.md)) |
| Escalation | After 3 fix attempts, or when the risk gate triggers: label `needs-human`, a PR comment, and the ticket moves to "Blocked" |

Required checks, once the `Workflow` tickets are done, will be `gate`, `pr-title`, `risk-gate`, `gitleaks`, and `osv-scan`.

GitHub blocks `pull_request_target` by default on public repositories since 2 December 2026. Workflows that need it require an Actions event policy for their exact file path.

`ai-review` starts as advisory. It runs on `pull_request_target` for ready, same-repository PRs from humans and reads their diff through the API. Findings cite PR lines in the review run, which GitHub associates with the base commit. The workflow adds no PR comments. It skips diffs above 40 files, 800 changed lines, 1 MiB raw, or 100 KiB of review input. A validated blocking finding fails the report job. The maintainer will decide whether to require `ai-review` after the pilot. `autofix` is pending.

#### Risk gate

A risky PR passes `risk-gate` once the protected workflow records a valid approval for its current revision and risk metadata. The `human-approved` label displays that approval. The following changes require approval.

| Rule | Detection |
| --- | --- |
| Workflows | `.github/**` |
| Agent, hook and tool configuration | At any depth, `.lefthook/`, `.claude/`, `.codex/`, `.agents/`, `.grace/`, `.mcp.json`, `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `.tool-versions`, Lefthook YAML, TOML, JSON and JSONC files including `lefthook-local.yml`, mise TOML variants including `.mise.toml` and `mise.*.toml`, and the `mise/`, `.mise/` and `.config/mise/` directories |
| Code or shell execution | New code paths that run project code or shell commands, including agent bridge and render workers |
| Provider API keys | Changes to how keys are read, stored or sent |
| Project format | Project domain or infrastructure changes until MDS-9 narrows the paths |
| Test, coverage and lint configuration | Configuration changes, including nested `biome.json` and `biome.jsonc` |
| Release and dependencies | Configuration changes including `tsdown.config.*` and `.pnpmfile.cjs`. For the npm minor and patch exception, every PR commit must have `dependabot[bot]` as both GitHub author and committer, with a GitHub-verified signature. |
| Test deletion | Deletion of a test file |
| Breaking change | A title or commit with `type!:`, or a breaking-change footer |

Path rules are case-insensitive. [ADR-0012](../adr/0012-tighten-risk-gate-controls-before-rollout.md) records the changes to the risk rules and approval procedure.

A PR declares a breaking change when its title has `!` before the colon (`feat!:`, `feat(api)!:`), when its body has a `BREAKING CHANGE:` or `BREAKING-CHANGE:` footer at the start of a line, or when one of its commits has either. `risk-gate` checks PR metadata and the squash title and body returned by GitHub's GraphQL preview, including any explicit auto-merge overrides. An incomplete file list, an unreadable patch or more than 250 commits fails the gate until the maintainer approves. A pure rename can be classified from its paths. Evaluation fails if the squash settings or preview cannot be verified for the live PR, or if a merge queue would control the message.

The maintainer explicitly approves the PR number, the reviewed head SHA, the base ref and SHA, and the reviewed risk metadata. Approval stays bound to the exact reviewed head SHA. Immediately before labelling, compare the current head SHA with the reviewed SHA. The workflow verifies the head in the label event against the live head. Before a manual merge, confirm that the recorded approval covers the reviewed SHA. A mismatch requires review and fresh approval. Only the protected `risk-gate` workflow may record that approval; `human-approved` displays it. A missing, revoked or mismatched record blocks the merge, so new commits, a rebase, a new base or edited risk metadata require a new approval. `risk-gate` becomes a required check only after the dry run of [ADR-0004](../adr/0004-merge-pull-requests-autonomously-behind-a-risk-gate.md) succeeds. Until then, only the maintainer starts a merge, by merging a reviewed pull request or enabling auto-merge on it; agents do not enable auto-merge themselves. During rollout, `dependabot-auto-merge` may merge a verified Dependabot npm minor or patch update only after required checks pass and only if GitHub enforces the verified head SHA at merge time (the auto-merge request carries the expected head commit). Otherwise, the maintainer merges it. Deleting a test file triggers `risk-gate`; `test-guard` permits it only with a valid recorded approval for the current revision. Anyone with write access to the repository can still forge the label (MDS-51).

The workflow checks out the protected `main` SHA and reads PR data through the GitHub API. For an owner label event it writes an immutable Actions artifact named `risk-approval-v1-<pr>-<sha256>`. Its name binds the repository, PR number, head and base, GitHub's test merge SHA, PR and effective squash title and body, rule matches and latest label event ID. The reader verifies the artifact's workflow path, event, repository and head through the Actions API. Removing the label revokes the approval. Expiry or deletion of the artifact requires a fresh approval. The workflow cleans up stale labels after evaluation and revisits open PRs on pushes to `main`, hourly, and on manual dispatch.

An owner label can be removed before its approval artifact is visible. A sweep or an evaluation already running can see the label before the labelled-event run uploads the artifact. The publish step can see the same condition if the artifact list lags behind the upload. The evaluation blocks the PR and can remove the label. If this happens, wait for the runs to finish, verify the reviewed head SHA and apply the label again.

The workflow publishes the `risk-gate` commit status on the verified test merge SHA. Editing the PR title, body, labels or auto-merge request can leave that SHA unchanged. A previous `success` may still satisfy the ruleset until the new run publishes `pending`. A ruleset can select the GitHub Actions app as a status source. That setting authenticates the app identity and gives no guarantee about the workflow path. Keep the rollout manual unless the dry run establishes both source enforcement and immediate invalidation.

GitHub accepts custom title and body text in the manual merge dialog and REST merge request. The workflow cannot inspect those values before the merge. Before a manual squash, verify the current risk-gate result and use the exact title and body that were reviewed. [Merge a pull request](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)

`test-guard` runs the guard and its approval reader from a separate checkout of the test merge's base parent. It permits a deletion only if the protected workflow recorded approval for the current base, head, test merge SHA and risk metadata. If both jobs start as the owner applies the label, rerun a failed `test-guard` once `risk-gate` has recorded the approval. Disabled or focused tests, lost cases in other files and lowered thresholds still fail. The `autofix` agent cannot edit `.github/**` or test configuration.

##### Post-merge dry run

Use disposable PRs in a public test repository with the workflow on its protected default branch. Apply the Actions event policies in the rollout PR. Use a disposable ruleset to exercise the required `risk-gate` context.

Verify these platform assumptions first, with the permissions and events used in production.

1. Use the workflow's `GITHUB_TOKEN` to read the GraphQL repository squash settings and the PR's squash preview. Repeat with the token used by `test-guard` on a fork PR. [Repository settings](https://docs.github.com/en/graphql/reference/repos#repository) · [Pull request preview](https://docs.github.com/en/graphql/reference/pulls#pullrequest)
2. Publish `risk-gate` on the test merge SHA and verify that `gate`, `pr-title`, `gitleaks` and `osv-scan` on the head SHA still satisfy the disposable ruleset. Inspect the merge box and record the SHA GitHub evaluates. [Required status checks](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks#conflicts-between-head-commit-and-test-merge-commit)
3. Read the owner-label `pull_request_target` run from the Actions API. Compare its `head_sha` to the PR head and verify that the approval reader finds the record. [Get a workflow run](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run)

**Dry-run finding 1 (2026-12-13).** PR #25 failed with `Could not verify squash defaults`. A `push` run on a temporary branch copied both jobs' permissions. With the `risk-gate` permissions, REST omitted `allow_squash_merge`, `squash_merge_commit_title` and `squash_merge_commit_message`. The admin view showed squash enabled with `PR_TITLE` and `PR_BODY`. GraphQL returned those settings and the squash preview with both permission sets. The gate uses the preview in the approval binding and rechecks it before publication. Verification on `pull_request_target` and with the `pull_request` token for `test-guard` on a fork PR remains open. [Failed job](https://github.com/Nathandelenclos/motion-design-studio/actions/runs/49056215577/job/150896815277) · [Permissions diagnostic](https://github.com/Nathandelenclos/motion-design-studio/actions/runs/49094162458)

GitHub documents that auto-merge uses defaults when the headline and body are omitted. Two active squash requests for public Dependabot PRs returned `null` for both fields in GraphQL and REST. The trial with this repository's Dependabot workflow remains open. [GitHub GraphQL input](https://docs.github.com/en/graphql/reference/pulls#enablepullrequestautomergeinput) · [Observed request](https://github.com/arkanwolfshade/mc-fd-dist/pull/122)

**Dry-run finding 2 (2026-12-13).** The gate on `bc0b0fc` exhausted its three one-second waits for PR #28 and the sweep that included PRs #32 and #33. The logs show the verification failure without the underlying REST state. A later run classified PR #35 as `provider-keys`. After `main` advanced to `36da28f`, the PR API and merge ref for #35 still returned a test merge with `7088997` as its base parent. GitHub calculates mergeability asynchronously, and the merge ref can lag. The gate now makes up to five reads of the PR with waits of one, two, four and eight seconds. It blocks immediately on a reported conflict and blocks when the last read still cannot prove that the test merge has the exact live base and head as parents. Final status and approval still require that verified revision. [PR #28 job](https://github.com/Nathandelenclos/motion-design-studio/actions/runs/49096952848/job/151026055187) · [Sweep job](https://github.com/Nathandelenclos/motion-design-studio/actions/runs/49096885664/job/151025839378) · [PR #35 run](https://github.com/Nathandelenclos/motion-design-studio/actions/runs/49097954487) · [GitHub mergeability](https://docs.github.com/en/rest/guides/using-the-rest-api-to-interact-with-your-git-database#checking-mergeability-of-pull-requests)

A four-minute deadline covers test merge verification across the entire run, including rechecks. When it expires during a sweep, each remaining PR gets a verification failure without another poll.

Check the ruleset and the result GitHub uses.

```sh
repo=OWNER/TEST_REPO
pr=123
gh api "repos/$repo/actions/policies"
gh api "repos/$repo/rules/branches/main"
gh run list -R "$repo" -w risk-gate.yml --limit 10
gh pr view "$pr" -R "$repo" --json headRefOid,baseRefName,mergeStateStatus,autoMergeRequest,statusCheckRollup
merge_sha=$(gh api "repos/$repo/git/ref/pull/$pr/merge" --jq .object.sha)
gh api "repos/$repo/commits/$merge_sha/status" \
  --jq '.statuses[] | select(.context == "risk-gate") | {state, creator: .creator.login, target_url}'
gh api "repos/$repo/actions/artifacts" \
  --jq '.artifacts[] | select(.name | startswith("risk-approval-v1-")) | {name, expired, run: .workflow_run.id}'
```

- [ ] A routine PR gets a passing status. A risky PR stays blocked with all other required checks passing. A successful result with the same name from a different integration or workflow must leave it blocked. Inspect the trusted run from `target_url` with `gh run view "$run_id" -R "$repo" --json event,workflowName,headSha,url`.
- [ ] A non-owner writer applies the display label with `gh pr edit "$pr" -R "$repo" --add-label human-approved`. Verify that no approval artifact is created. Repeat as the owner and verify that the trusted run records approval for the reviewed revision.
- [ ] Revoke approval with `gh pr edit "$pr" -R "$repo" --remove-label human-approved`. Query the merge state immediately, then after the workflow finishes. Both observations must show that the approval cannot satisfy the requirement.
- [ ] Reapply approval before each revision probe. Push a fresh commit with `git commit --allow-empty -m 'test: advance dry-run head' && git push`. Advance the base separately by landing an unrelated PR in the test repository. For each probe query the merge state immediately, then inspect the new test merge SHA and verify that the old approval cannot satisfy it.
- [ ] With an approved risky PR, edit the title with `gh pr edit "$pr" -R "$repo" --title 'fix: update reviewed title'` and edit the body with `gh pr edit "$pr" -R "$repo" --body 'Updated review text'` in separate probes. Check immediate invalidation at the same head SHA.
- [ ] On a routine PR, introduce a breaking footer without a commit using `gh pr edit "$pr" -R "$repo" --body 'BREAKING CHANGE: dry run'`. Verify the original passing result no longer satisfies the requirement immediately.
- [ ] On a disposable PR with a separate required check deliberately held, have the maintainer enable a squash request with `gh pr merge "$pr" -R "$repo" --auto --squash --subject 'fix: reviewed squash' --body 'Reviewed body'`. Apply owner approval and verify it. Disable auto-merge with `gh pr merge "$pr" -R "$repo" --disable-auto`, then repeat with a changed subject or body. Verify that neither change can use the earlier approval. Inspect the live `autoMergeRequest` with `gh pr view "$pr" -R "$repo" --json autoMergeRequest`. Disable auto-merge before removing the held check.
- [ ] With the required check held, repeat the auto-merge probe without `--subject` or `--body`, as the Dependabot workflow does. Inspect the title and body fields in GraphQL and REST and verify that the gate uses the squash preview. Disable auto-merge before removing the held check.
- [ ] Review the head of a risky PR, then push a commit just before the maintainer applies the label. Read the current head SHA and compare it with the reviewed SHA. Withhold the label when they differ and verify the gate still blocks the PR. Review the new head, then verify that the recorded approval applies to the SHA you reviewed.
- [ ] In a disposable test repository, open the manual squash confirmation for an approved risky PR and change the squash title. Record whether GitHub still offers to merge with the existing approval. Cancel, restore the reviewed title and verify that the confirmation matches the reviewed title and body.
- [ ] Confirm an approved test deletion passes `test-guard` and the same deletion fails once approval is revoked.

Record each observed result on MDS-4. Keep production rules and agent auto-merge unchanged if any probe fails or cannot be verified.

#### Pull requests from forks

External contributions get an AI review with restricted tools. They are never auto-fixed nor auto-merged: the maintainer merges them. `claude-code-action` skips fork PRs and restricts authors without write access by default; keep it that way.

#### Dependency updates

Dependabot PRs go through the same loop. Only verified Dependabot npm minor or patch updates qualify for auto-merge. Required checks must pass. During rollout, GitHub must also enforce the verified head SHA at merge time. All other updates require maintainer approval.

#### Secrets

The `update-branches` workflow rebases outdated PRs with auto-merge enabled. It uses the `PAT` secret, because pushes made with the default `GITHUB_TOKEN` do not trigger CI. `PAT` is stored in a GitHub Actions environment restricted to the protected `main` branch. Only the trusted `update-branches` job uses it, and that job never checks out or executes pull request code.

- Owner: the maintainer.
- Token: fine-grained personal access token, scoped to this repository only, with `contents: write` and `pull-requests: write`.
- Expiry: 30 days.
- Rotation, before expiry: create the new token, update the `PAT` secret, then revoke the old token.
- When it expires, `update-branches` fails and outdated PRs must be rebased by hand until the secret is updated.
- If it leaks: revoke the token immediately, then create a new one and update the secret.

Never write a token value in code, docs, logs or tickets.

## Board columns

To Do, In Progress, In Review, Blocked, Done. Kaneo moves tickets on GitHub events: branch pushed to In Progress, PR opened to In Review, PR merged to Done. Escalations move to Blocked.

## Definition of done

- Acceptance criteria met and checked against the plan.
- Tests cover every new function, route and component.
- Grace validation recorded for the resolution.
- Docs and ADRs updated when behaviour or decisions changed.
- No secret in code, logs or test fixtures.
- Merged on `main` with all required checks green.
