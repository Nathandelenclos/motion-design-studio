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

GitHub blocks `pull_request_target` by default on public repositories since 2 December 2026, so workflows here use `pull_request`; MDS-5 must design `ai-review` within that limit or add a path-scoped event policy.

`ai-review` starts as advisory. It runs on `pull_request_target` for ready, same-repository PRs from humans and reads their diff through the API. Findings cite PR lines in the review run, which GitHub associates with the base commit. The workflow adds no PR comments. It skips diffs above 40 files, 800 changed lines, 1 MiB raw, or 100 KiB of review input. A validated blocking finding fails the report job. The maintainer will decide whether to require `ai-review` after the pilot. `autofix` is pending.

#### Risk gate

A risky PR passes `risk-gate` only when the protected workflow has recorded a valid approval for its current revision and risk metadata; the `human-approved` label displays that approval. A PR is risky when it:

- touches `.github/**`;
- adds a code path that runs project code or shell commands (agent bridge, render workers);
- changes how provider API keys are read, stored or sent;
- changes the project file format in a way that breaks existing projects;
- changes test, coverage or lint configuration;
- changes release configuration;
- declares a breaking change (`type!:` or `BREAKING CHANGE:`).

A PR declares a breaking change when its title has `!` before the colon (`feat!:`, `feat(api)!:`), when its body has a `BREAKING CHANGE:` or `BREAKING-CHANGE:` footer at the start of a line, or when one of its commits has either. `risk-gate` checks the effective squash title and body, including auto-merge overrides, and every PR commit for breaking-change markers. A change to either effective field invalidates approval. Merging stays blocked if either field cannot be verified. When `risk-gate` cannot read every commit, for example past the 250 commits the GitHub API lists, it fails until the maintainer approves. Editing the title or body runs `risk-gate` again.

The maintainer explicitly approves the PR number, the reviewed head SHA, the base ref and SHA, and the reviewed risk metadata. Only the protected `risk-gate` workflow may record that approval; `human-approved` displays it. A missing, revoked or mismatched record blocks the merge, so new commits, a rebase, a new base or edited risk metadata require a new approval. `risk-gate` becomes a required check only after the dry run of [ADR-0004](../adr/0004-merge-pull-requests-autonomously-behind-a-risk-gate.md) succeeds. Until then, only the maintainer starts a merge, by merging a reviewed pull request or enabling auto-merge on it; agents do not enable auto-merge themselves. During rollout, `dependabot-auto-merge` may merge a verified Dependabot npm minor or patch update only after required checks pass and only if GitHub enforces the verified head SHA at merge time (the auto-merge request carries the expected head commit). Otherwise, the maintainer merges it. Deleting a test file triggers `risk-gate`; `test-guard` permits it only with a valid recorded approval for the current revision. Anyone with write access to the repository can still forge the label (MDS-51).

CI fails when a test file is deleted without a valid approval record for the current PR revision and risk metadata, when `.skip` or `.only` appears, or when diff coverage drops below the threshold. The `autofix` agent cannot edit `.github/**` nor test configuration.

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
