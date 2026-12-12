# ADR-0005: Require up-to-date branches with auto-merge

Date: 2026-12-12

## Status

Accepted (Nathan Delenclos, autonomous V1 session delegated to the coordinator agent, 2026-12-12)

## Context and problem

Several agents open pull requests at the same time ([parallel delivery](../development/parallel-delivery.md)). Two pull requests can each be green and still break `main` once combined. With autonomous merging ([ADR-0004](0004-merge-pull-requests-autonomously-behind-a-risk-gate.md)), nobody watches the second merge.

Observed state: the `main` ruleset does not require branches to be up to date. The repository is owned by a user account, where GitHub does not offer merge queues.

## Decision criteria

1. CI has passed on the combination that lands on `main`.
2. No human action when `main` moves.
3. Works on a repository owned by a user account.
4. Limited extra secrets and CI minutes.

## Considered options

### Allow branches that are behind `main`

- Pros: no rebase, no secret, the fewest CI runs.
- Cons: fails criterion 1.
- Risks: a broken `main`, found after the merge.

### Require up-to-date branches and rebase them automatically

- Pros: meets criteria 1 to 3.
- Cons: needs a personal access token stored as a secret, and each merge triggers a new CI run on the other open pull requests.
- Risks: an expired token stops the rebases; a leaked token can write to the repository.

### Merge queue

- Pros: GitHub tests the combination before merging, without rebasing branches.
- Cons: fails criterion 3.

## Decision

The `main` ruleset requires branches to be up to date before merging. An `update-branches` workflow rebases outdated pull requests that have auto-merge enabled.

- It runs on pushes to `main` and every hour. The schedule is needed because a merge made by auto-merge enabled with `GITHUB_TOKEN`, as for Dependabot, does not trigger `push` workflows.
- It only touches pull requests from this repository, not from forks, and uses `gh pr update-branch --rebase`.
- It excludes Dependabot pull requests from token rebases and comments `@dependabot rebase` on them instead, so every commit still passes the provenance check of `dependabot-auto-merge`. If Dependabot cannot rebase, the pull request stays open for the maintainer.
- It uses the `PAT` secret, because commits pushed with `GITHUB_TOKEN` do not trigger CI. `PAT` is stored in a GitHub Actions environment restricted to the protected `main` branch. Only the trusted `update-branches` job uses it, and that job never checks out or executes pull request code. The token's scope, expiry and rotation are in [Secrets](../development/workflow.md#secrets).
- A rebase conflict raises a warning and the workflow moves on to the next pull request.

## Consequences

### Positive

- `main` only receives combinations that CI has tested.
- Agents do not watch `main` to rebase their open pull requests.

### Negative

- With several auto-merge pull requests open, every merge rebases the others and runs their CI again. The added CI time is unknown.
- A rebase invalidates the approval record for a risky pull request. The maintainer must approve the new revision ([ADR-0004](0004-merge-pull-requests-autonomously-behind-a-risk-gate.md)).
- A conflicting pull request stays open until someone rebases it by hand.
- When the token expires, outdated pull requests must be rebased by hand.

### Follow-up

- The maintainer accepts this ADR before the `update-branches` workflow merges, and creates the `PAT` secret.
- The strict (up to date) policy is turned on once `update-branches` works, with the maintainer's approval of the exact command.
- The `update-branches` pull request verifies two unknowns:
  - whether rebasing over workflow changes needs the token's `workflows` permission;
  - that a Dependabot pull request rebased through `@dependabot rebase` still passes the commit check of `dependabot-auto-merge`.

## Links

- [Managing a merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)
- [Triggering a workflow from a workflow](https://docs.github.com/en/actions/using-workflows/triggering-a-workflow#triggering-a-workflow-from-a-workflow)
- [Dependabot auto-merge workflow](../../.github/workflows/dependabot-auto-merge.yml)
