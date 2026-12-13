# ADR-0004: Merge pull requests autonomously behind a risk gate

Date: 2026-12-12

## Status

Accepted (Nathan Delenclos, autonomous V1 session delegated to the coordinator agent, 2026-12-12)

Amended on 2026-12-13 in the autonomous V1 session to clarify the approval timing, extend the risk rules and add rollout probes.

## Context and problem

Coding agents write most changes. In the [delivery workflow](../development/workflow.md), a human approves the plan of a ticket and the acceptance of an ADR, and everything after that should run without a human. Some changes can still do harm that CI checks do not see, for example a workflow edit that exposes a secret, or a lint configuration edit that turns a check off.

Observed state: the `main` ruleset requires a pull request, squash merges, resolved conversations and the checks `architecture`, `pr-title`, `gitleaks` and `osv-scan`. It requires no approving review. Nothing distinguishes a risky pull request from a routine one.

Out of scope: AI review and autofix. Keeping branches up to date is [ADR-0005](0005-require-up-to-date-branches-with-auto-merge.md).

## Decision criteria

1. The maintainer only spends attention on plans, ADRs and risky changes.
2. A pull request cannot change the rules it is checked against.
3. An approval covers the commit and the base branch the maintainer reviewed, nothing later.
4. No new service or dependency to run and secure.

## Considered options

### The maintainer merges every pull request

- Pros: simplest setup, a human sees every change.
- Cons: fails criterion 1. With up to four agents working at once, review becomes the bottleneck.
- Risks: merging by habit, without reading.

### Automation merges every pull request that passes CI

- Pros: meets criteria 1 and 4.
- Cons: the checks can be weakened by the pull request they judge. No human looks at changes to workflows, secrets handling or release configuration.
- Risks: a prompt injected into an agent can reach `main` and the release pipeline.

### Automation merges, behind a risk gate

- Pros: meets the four criteria. Routine changes merge alone, listed risks wait for the maintainer.
- Cons: a workflow and a script to maintain and test.
- Risks: the rules match paths and words, so they can miss a risk or flag a harmless change.

## Decision

Pull requests merge through GitHub auto-merge. A required check named `risk-gate` fails on risky changes. A risky pull request passes `risk-gate` only when the protected workflow has recorded a valid approval for its current revision and risk metadata. The `human-approved` label displays that approval.

### Rules

| Rule | Detection |
| --- | --- |
| Workflows | `.github/**` |
| Agent and hook tooling | `.lefthook/**`, `.claude/**`, `.codex/**`, `.agents/**`, `.grace/**`, `.mcp.json`, `AGENTS.md`, `CLAUDE.md`, `mise.toml` |
| Runs code or shell | `src/agent-bridge/**`, `src/render/{infrastructure,interface}/**`; added lines with `child_process`, `execa` or `worker_threads` |
| Provider keys | `src/{narration,music,sound-effects,assistant}/infrastructure/**`, `src/catalog/compose.ts`, `src/**` paths containing `key`, `secret` or `credential`; added lines with `@napi-rs/keyring` or matching `process.env.*(KEY\|TOKEN\|SECRET)` |
| Project format | `src/project/{domain,infrastructure}/**`, until MDS-9 narrows the path |
| Test and lint configuration | `biome.json*`, `tsconfig*.json`, `vitest.config.*`, `playwright.config.*`, `.dependency-cruiser.cjs`, `scripts/lint-architecture.js`, `lefthook.yml`, `commitlint.config.*`, `.gitleaks*`, `osv-scanner.toml`, `package.json` `scripts` |
| Release and install | `cliff.toml`, `.npmrc`, `pnpm-workspace.yaml`, `.node-version`, `pnpm-lock.yaml`, `tsdown.config.*`, `.pnpmfile.cjs`, `package.json` `publishConfig`, `files`, `bin`, `engines` and `packageManager` |
| Breaking change | `!` before the colon in the title; a `BREAKING CHANGE:` or `BREAKING-CHANGE:` footer in the body; either one in any commit |

Only dependency fields of `package.json` and lockfile entries belonging to a verified Dependabot npm minor or patch update are exempt. `risk-gate` verifies that provenance itself for the exact revision under evaluation, with the same rules as `dependabot-auto-merge` (every commit authored by Dependabot, verified, committed by `web-flow`), and gates the pull request when the proof is unavailable. Every other dependency or tooling change is gated. ADR-only changes follow the maintainer acceptance process of the ADR index.

An incomplete patch, a truncated file list or more than 250 commits counts as a risk and requires owner approval. For a pure rename, the names alone suffice.

### Trust boundary

`risk-gate` runs from the protected `main` base SHA and treats pull request content as data. On GitHub that means `pull_request_target`, which GitHub blocks by default on public repositories since 2 December 2026: the repository needs an Actions event policy that allows it for this workflow path only. It never checks out or runs pull request code. It reads files and commits through the API as data, and passes pull request text through environment variables, never into a shell command.

### Label lifecycle

- The maintainer explicitly approves the pull request number, the reviewed head SHA, the base ref and SHA, and the reviewed risk metadata (title, body, rule matches). The maintainer checks that the current head SHA matches the reviewed head immediately before applying `human-approved`. Only the protected `risk-gate` workflow may record that approval. The label displays the approval.
- `risk-gate` evaluates the effective squash commit title and body, including overrides on the auto-merge request. An approval becomes invalid if either changes, and merging stays blocked if either cannot be verified.
- A missing, revoked or mismatched record blocks the merge. A new commit, a rebase, a new base or a change to the risk metadata makes the record mismatch.
- `risk-gate` discards stale events and publishes its result for the exact revision only. Removing the label is asynchronous cleanup, not the control.
- A label added by anyone other than the repository owner records nothing.

Keep merges manual until a dry run confirms that GitHub accepts only the trusted workflow's result and blocks merging immediately after approval revocation or a change to the head, base or risk metadata. The dry run includes a routine pull request that becomes risky without a new commit. Enable auto-merge for agents only after these checks pass and `risk-gate` is required. Until then, only the maintainer starts a merge, by merging a reviewed pull request or enabling auto-merge on it; agents do not enable auto-merge themselves. During rollout, `dependabot-auto-merge` may merge a verified Dependabot npm minor or patch update only after required checks pass and only if GitHub enforces the verified head SHA at merge time (the auto-merge request carries the expected head commit). Otherwise, the maintainer merges it.

Related decisions of the maintainer: deleting a test file triggers `risk-gate`, and `test-guard` permits the deletion only when the protected workflow has recorded a valid approval for the current PR revision and risk metadata; Dependabot updates of GitHub Actions need the label because they touch `.github/**`.

## Consequences

### Positive

- Routine pull requests merge without a human.
- The maintainer's approval is visible on the pull request and tied to one commit.

### Negative

- Until AI review is required (MDS-5), a routine pull request merges on CI checks alone.
- Agents on the maintainer's machine use the maintainer's GitHub login. They can add `human-approved` or edit the ruleset, and `risk-gate` cannot tell them apart from the maintainer. Preventing this is deferred to MDS-51.
- A repository writer can apply the display label. The dry run must verify that GitHub accepts only the protected workflow's result.
- The record covers the head shown when the maintainer applies the label. A commit pushed after review but before labelling can become the head recorded for that event, so the maintainer must check the SHA and review any new commits before labelling.
- A rebase invalidates the approval record for a risky pull request. The maintainer must approve the new revision.
- Whether a pull request can satisfy the required check with its own job named `risk-gate` is not verified yet.

### Follow-up

- The maintainer accepts this ADR before the `risk-gate` workflow merges.
- The dry run checks the job name question above, revocation, head, base and metadata changes, squash title and body overrides, and a routine pull request that becomes risky without a new commit. It also exercises a push just before labelling and a modified title during a manual squash.
- The required check is added to the ruleset only after the dry run above succeeds. An agent applies ruleset changes only after the maintainer approves the exact command.
- Until `risk-gate` is required, agents do not enable auto-merge on MDS-4 pull requests.
- MDS-9 narrows the project format path, MDS-51 addresses agents applying the label.

## Links

- [Risk gate in the delivery workflow](../development/workflow.md#risk-gate)
- [Events that trigger workflows: `pull_request_target`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request_target)
- [Automatically merging a pull request](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/automatically-merging-a-pull-request)
