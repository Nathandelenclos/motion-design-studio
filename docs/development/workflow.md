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
| Review | Advisory Claude Sonnet 5.5 review with inline comments on the exact CI revision. A valid blocking finding fails the advisory job. |
| Fix | A failed CI run or valid blocking finding can start autofix on an owner-authorized branch. A dedicated GitHub App publishes a validated patch and triggers CI again. |
| Merge | Auto-merge once the branch is up to date with `main`, required checks pass and all conversations are resolved ([ADR-0004](../adr/0004-merge-pull-requests-autonomously-behind-a-risk-gate.md), [ADR-0005](../adr/0005-require-up-to-date-branches-with-auto-merge.md)) |
| Escalation | If three fix attempts are exhausted, the risk gate triggers, or the workflow cannot safely proceed, the PR may receive `needs-human` and a comment. The maintainer handles the ticket on the board. |

Required checks, once the `Workflow` tickets are done, will be `gate`, `pr-title`, `risk-gate`, `gitleaks`, and `osv-scan`.

GitHub blocks `pull_request_target` by default on public repositories since 2 December 2026. Workflows that need it require an Actions event policy for their exact file path.

`ai-review.yml` runs from protected `main` when the CI workflow completes. It checks the CI run and the live PR through GitHub. It skips forks, drafts, bots, reruns, stale revisions, incomplete patches, and diffs above 40 files, 800 changed lines, 1 MiB of file data, or 100 KiB of model input. The workflow reads the diff as data and sends the scanned input to Claude with tools disabled. A separate job validates the finding and its inline position before posting it as a GitHub comment. AI review remains advisory. `risk-gate.yml` is the only workflow allowed to use `pull_request_target`.

The same protected run calls `autofix.yml` on an eligible CI failure or blocking review. Each proposed text replacement must match exactly once in an existing regular source file changed by the PR. The publisher checks the current branch, base, head, risk rules, and patch before asking GitHub to append the commit to that exact head. It rejects test changes and limits edits to permitted source paths. An app commit goes through ordinary CI. The maintainer reads the final revision and starts the merge during the pilot. Automated review comments stay open for a human to resolve.

| Threat | Control |
| --- | --- |
| A fork or same-repository PR tries to influence a privileged run | GitHub resolves the source run and PR. The privileged jobs use the protected revision and handle PR content as data. |
| The diff or a CI log instructs Claude to read credentials or write code | Scan bounded input for secrets and disable model tools. Only the publisher can write, after checking the exact target and the patch. |
| An update races a validated fix or a worker is redelivered | GitHub checks the expected head when it writes. Per-PR concurrency and protected run history limit repeated model calls. |

CI error excerpts are read from a GitHub log URL for the verified job. The download sends no GitHub token to the storage host. Only bounded diagnostics that pass secret scanning go to Anthropic.

Claude returns plain JSON text in one turn. The protected runner extracts only the successful final response and checks the review or edit schema before publishing anything.

##### Owner setup for the AI pilot

1. In a disposable repository, try the workflow with the same Actions event policy and branch protection. Verify that CI wake-ups identify the exact live PR, a ready event triggers review, missing secrets skip with a notice, model calls have no tools, and usage reservations survive cancellations and deduplicate replays. Test a commit through the app and confirm that it starts CI. Verify that the app cannot write protected branches or tags, that invalid patches produce no commit, and that a fix does not carry forward risk approval. Keep the pilot disabled until these checks pass.
2. Create `ai-pilot-provider` and `ai-pilot-writer` in GitHub Actions environments. Limit each environment to the branch `main` under **Selected branches and tags**. Include no tag or PR ref. Protect `main` and turn off environment protection bypass. Store `CLAUDE_CODE_OAUTH_TOKEN` in the provider environment. Turn Claude usage credits and auto-reload off for the subscription used by this pilot, and keep the billing cap for out-of-plan calls at zero.
3. Create a dedicated, private GitHub App for the publisher. Grant Contents read/write and the implicit Metadata read permission. Install it exclusively on this repository. Give it no rule bypass. Apply a branch ruleset restricting creation, update, and deletion outside `autofix/*` and a tag ruleset restricting those operations on all tags. Give the maintainer a bypass for those two rulesets only where needed for repository work. Keep the existing rules for `main` active. Verify both rulesets in the disposable repository. Add the app's client ID as `CLAUDE_AUTOFIX_APP_ID` and its private key as `CLAUDE_AUTOFIX_APP_PRIVATE_KEY` in the writer environment. Precreate the repository's `needs-human` label. Follow the [AI pilot credential lifecycle](#ai-pilot-credential-lifecycle).
4. Define the repository Actions variable `MDS_AI_PILOT` only after creating the provider environment. Its value is a JSON object with an ISO UTC `start` and a `prs` array of at most ten entries. Verify that each entry's GitHub author has write access before including the numeric `author` ID. For review alone, include the PR `number` and `author`. To authorize autofix, also add the exact branch of the form `autofix/fix-name` and its 40-character `head` commit ID. Review the initial head and leave auto-merge disabled on that PR. Confirm the new head yourself after an author push or rebase before updating the grant.

   ```json
   {
     "start": "2026-12-13T00:00:00Z",
     "prs": [
       { "number": 123, "author": 456 },
       {
         "number": 124,
         "author": 456,
         "branch": "autofix/fix-theme",
         "head": "0123456789abcdef0123456789abcdef01234567"
       }
     ]
   }
   ```

5. After verifying advisory review and creating the writer environment, set `MDS_AUTOFIX_ENABLED` to `true`. Remove that variable to stop autofix or remove `MDS_AI_PILOT` to stop both for subsequent runs. Allow at most four review sessions and three fix sessions per PR during the 14-day window. Each session has a one-turn and five-minute limit. Keep the same start time and PR cohort and retain Actions run and job history throughout the window. An exhausted subscription stops provider calls without a billable fallback. If an app commit cannot be verified in the workflow record, inspect the branch before authorizing any further write.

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

Only the repository owner can approve a risky PR. Review the exact base and head commits, the risk metadata and the effective squash title and body. Enable the reviewed squash request before approval if using auto-merge.

1. If `human-approved` is already present, remove it. Post a new PR comment containing only `risk-gate-approve BASE_SHA HEAD_SHA` with both full 40-character SHAs in that order. Keep the comment unedited.
2. Wait at least one second so GitHub records the comment before the label. Compare both reviewed SHAs with the live values immediately before applying `human-approved`. Use the protected `refs/heads/main` for the base and the current PR head for the head. If either differs, review the new revision and restart with a fresh comment. The owner then applies the label if it is absent. If the label reappeared during the procedure, restart to record a fresh owner label event.
3. Before manually squashing, verify that the passing `risk-gate` status applies to the test merge whose first parent is the reviewed base and whose second parent is the reviewed head. Compare the squash confirmation title and body with the exact text reviewed. Review again and record fresh approval for any mismatch.

The workflow requires the owner's GitHub account for both the label event and the comment. It compares the reviewed SHAs against the protected workflow base, the live base and the live PR head. A fork PR can receive approval through the same procedure. The workflow revisits open PRs on pushes to `main`, hourly, and on manual dispatch.

Agents may apply `human-approved` only if the maintainer explicitly asks in the current session. Use a command that prompts the maintainer for confirmation. If the client cannot ask, leave the label to the maintainer. Claude Code asks before matching `gh pr edit` and `gh issue edit` label additions and before any direct `gh api` call. The maintainer can also apply the label directly in GitHub.

Codex matches literal command prefixes in trusted checkouts. Use `gh pr edit --add-label human-approved PR` or the equivalent `gh issue edit` command, with the flag before the target. For REST, put `--method POST` before the endpoint. The rules prompt for leading `--add-label` flags with a separate value, the exact `--add-label=human-approved` form, GraphQL requests, and API calls starting with a payload flag or `--method` or `-X` followed by `POST`, `PUT` or `PATCH`. Title edits and plain REST reads use Codex's usual permissions. Target-first label edits and endpoint-first REST writes fall outside these project rules.

Agents and the maintainer share one GitHub login. The project rules cover selected local CLI invocations. GitHub sees requests through other clients as coming from the same account and has no separate agent identity to check. The project keeps the shared login for now.

The immutable Actions artifact `risk-approval-v2-<pr>-<sha256>` binds the repository, PR number, head and base, GitHub's test merge SHA, PR and effective squash title and body, rule matches and latest label event ID. The reader verifies the artifact's workflow path, event, repository and head. Removing the label revokes approval. A new base, head, risk metadata, expired or missing artifact requires fresh approval. A concurrent evaluation can see the label before the owner-label run uploads the artifact and report that approval is still pending. Wait for the owner-label run to finish, then use the procedure above if approval still needs to be recorded. If GitHub continues to report a test merge for an older revision, update the PR against `main` and review the new revision before approving it.

`risk-gate` becomes a required check only after the dry run of [ADR-0004](../adr/0004-merge-pull-requests-autonomously-behind-a-risk-gate.md) succeeds. Until then, only the maintainer starts a merge, by merging a reviewed pull request or enabling auto-merge on it. During rollout, `dependabot-auto-merge` may merge a verified Dependabot npm minor or patch update only after required checks pass and GitHub enforces the verified head SHA at merge time. Otherwise the maintainer merges it. Deleting a test file triggers `risk-gate`; `test-guard` permits it only with valid recorded approval for the current revision.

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
  --jq '.artifacts[] | select(.name | startswith("risk-approval-v2-")) | {name, expired, run: .workflow_run.id}'
```

- [ ] A routine PR gets a passing status. A risky PR stays blocked with all other required checks passing. A successful result with the same name from a different integration or workflow must leave it blocked. Inspect the trusted run from `target_url` with `gh run view "$run_id" -R "$repo" --json event,workflowName,headSha,url`.
- [ ] A non-owner writer applies the display label with `gh pr edit "$pr" -R "$repo" --add-label human-approved`. Verify that no approval artifact is created. Remove the label, then follow the owner approval procedure above and verify that the trusted run records approval for the reviewed revision. Repeat that procedure before each dry-run step that calls for fresh approval.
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

External contributions use the normal secret-free CI. The maintainer reviews and merges them manually.

#### Dependency updates

Dependabot PRs go through the same loop. Only verified Dependabot npm minor or patch updates qualify for auto-merge. Required checks must pass. During rollout, GitHub must also enforce the verified head SHA at merge time. All other updates require maintainer approval.

#### Secrets

##### AI pilot credential lifecycle

The maintainer owns both credentials. Each credential expires for pilot use **90 days after issuance** or sooner if its provider expires or revokes it. The maintainer records issuance and replacement dates without recording values, and rotates both credentials before day 90. The 90-day limit is enforced by the maintainer. Claude's setup token can remain valid for one year, and GitHub App private keys have no built-in expiry. Remove an overdue secret from its GitHub environment and revoke it at the provider before resuming the pilot. [Anthropic token lifetime](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token) · [GitHub App key lifecycle](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps)

- `CLAUDE_CODE_OAUTH_TOKEN` in `ai-pilot-provider`. Generate the replacement with `claude setup-token` under the maintainer's subscription. Replace the environment secret, verify the replacement in the disposable workflow, and revoke the old authorization under [Claude Code settings](https://claude.ai/settings/claude-code). If the token may have leaked, remove it from GitHub and revoke it immediately. With the secret absent, the provider jobs skip with a notice. A rejected or expired token fails the provider step and produces no review or patch.
- `CLAUDE_AUTOFIX_APP_PRIVATE_KEY` in `ai-pilot-writer`. Generate a second key in the dedicated app's settings, replace the environment secret, verify installation-token issuance, then delete the old key in the app's **Credentials → Key pairs** settings. For suspected compromise, disable autofix, cancel active writer runs, remove the secret and delete the compromised key. Suspend the app installation if an issued installation token may still be active. A missing key skips autofix with a notice. A rejected key fails token issuance and leaves the branch untouched.

##### Branch update credential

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
