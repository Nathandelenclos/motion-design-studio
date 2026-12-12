# ADR-0004: Merge pull requests autonomously behind a risk gate

Date: 2026-12-12

## Status

Proposed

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

Pull requests merge through GitHub auto-merge. A required check named `risk-gate` fails on risky changes until the repository owner adds the `human-approved` label.

### Rules

| Rule | Detection |
| --- | --- |
| Workflows | `.github/**` |
| Runs code or shell | `src/agent-bridge/**`, `src/render/{infrastructure,interface}/**`; added lines with `child_process`, `execa` or `worker_threads` |
| Provider keys | `src/{narration,music,sound-effects,assistant}/infrastructure/**`, `src/catalog/compose.ts`, `src/**` paths containing `key`, `secret` or `credential`; added lines with `@napi-rs/keyring` or matching `process.env.*(KEY\|TOKEN\|SECRET)` |
| Project format | `src/project/{domain,infrastructure}/**`, until MDS-9 narrows the path |
| Test and lint configuration | `biome.json*`, `tsconfig*.json`, `vitest.config.*`, `playwright.config.*`, `.dependency-cruiser.cjs`, `scripts/lint-architecture.js`, `lefthook.yml`, `commitlint.config.*`, `.gitleaks*`, `osv-scanner.toml`, `package.json` `scripts` |
| Release and install | `cliff.toml`, `.npmrc`, `pnpm-workspace.yaml`, `.node-version`, `pnpm-lock.yaml`, `package.json` `publishConfig`, `files`, `bin`, `engines` and `packageManager` |
| Breaking change | `!` before the colon in the title; a `BREAKING CHANGE:` or `BREAKING-CHANGE:` footer in the body; either one in any commit |

Only dependency fields of `package.json` and lockfile entries belonging to a verified Dependabot npm minor or patch update are exempt. `risk-gate` verifies that provenance itself for the exact revision under evaluation, with the same rules as `dependabot-auto-merge` (every commit authored by Dependabot, verified, committed by `web-flow`), and gates the pull request when the proof is unavailable. Every other dependency or tooling change is gated. ADR-only changes follow the maintainer acceptance process of the ADR index.

Input that `risk-gate` cannot read in full counts as a risk. This covers a truncated file list, a missing patch for a file in `src/` and more than 250 commits.

### Trust boundary

`risk-gate` runs from the protected `main` base SHA and treats pull request content as data. On GitHub that means `pull_request_target`, which GitHub blocks by default on public repositories since 2 December 2026: the repository needs an Actions event policy that allows it for this workflow path only. It never checks out or runs pull request code. It reads files and commits through the API as data, and passes pull request text through environment variables, never into a shell command.

### Label lifecycle

- When the repository owner adds `human-approved`, `risk-gate` records a `human-approved` commit status on the head for the current base branch.
- A risky pull request passes only with both the label and that status, written by `github-actions[bot]`, on the current head and base.
- A new commit, a rebase or a new base voids the approval. `risk-gate` removes the label whenever the head and base have no matching approval, on risky and routine pull requests alike.
- Approval is accepted only when a trusted record written by `risk-gate` explicitly identifies the pull request number, the reviewed head SHA, the base ref and SHA, and the risk-relevant metadata (title, body, rule matches) the maintainer reviewed. A revision mismatch or a revocation blocks the merge. `risk-gate` discards stale events and publishes its result for that exact revision only. Label removal is asynchronous cleanup, not the control.
- A label added by anyone else records nothing.

`risk-gate` is made a required check, and auto-merge is enabled for risky pull requests, only after a dry run proves that GitHub accepts its result only from the trusted workflow and rejects stale results after an approval is revoked or the risk-relevant metadata changes. Until then, risky pull requests are merged by hand.

Related decisions of the maintainer: a legitimate test deletion passes `test-guard` with `human-approved`; Dependabot updates of GitHub Actions need the label because they touch `.github/**`.

## Consequences

### Positive

- Routine pull requests merge without a human.
- The maintainer's approval is visible on the pull request and tied to one commit.

### Negative

- Until AI review is required (MDS-5), a routine pull request merges on CI checks alone.
- Agents on the maintainer's machine use the maintainer's GitHub login. They can add `human-approved` or edit the ruleset, and `risk-gate` cannot tell them apart from the maintainer. Preventing this is deferred to MDS-51.
- Anyone with write access to the repository can forge the label and the status.
- The maintainer approves a specific head SHA. A commit pushed between the review and the click does not match the record and blocks the merge until a new approval.
- On a risky pull request, each rebase after `main` moves asks for the label again.
- Whether a pull request can satisfy the required check with its own job named `risk-gate` is not verified yet.

### Follow-up

- The maintainer accepts this ADR before the `risk-gate` workflow merges.
- The dry run of the workflow checks the job name question above.
- The required check is added to the ruleset only after the dry run above succeeds. An agent applies ruleset changes only after the maintainer approves the exact command.
- Until `risk-gate` is required, agents do not enable auto-merge on MDS-4 pull requests.
- MDS-9 narrows the project format path, MDS-51 addresses agents applying the label.

## Links

- [Risk gate in the delivery workflow](../development/workflow.md#risk-gate)
- [Events that trigger workflows: `pull_request_target`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request_target)
- [Automatically merging a pull request](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/automatically-merging-a-pull-request)
