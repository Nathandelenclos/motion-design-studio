---
name: mds-ship
description: Ship a finished motion-design-studio ticket. Check tests, record the Grace review, compare the diff with the approved plan, open the pull request from the template and enable auto-merge. Use when the implementation of an approved plan is done.
---

# Ship a ticket

The gates are in [docs/development/workflow.md](../../../docs/development/workflow.md), sections Implementation and Pull request. This skill only lists the steps.

1. Rebase on the latest `main`: `git fetch origin && git rebase origin/main`. Never merge `main` into the branch.
2. Run the targeted tests for the changed files (`pnpm test <file>`), then `pnpm typecheck` and `pnpm lint`. All green. Integration and end-to-end suites run in CI.
3. Run the Grace review with the `grace-review` skill: `grace_review` with the plan's `resolutionId` and `format: "inline-v1"`, check every rule against the diff, then `grace_record_validation`. Fix blocking violations and record a new report. Keep the report id.
4. Compare `git diff origin/main...HEAD` with the approved plan: every step done, no file outside the plan, no new dependency, migration, CI or environment change the plan did not list. Report any deviation in the PR.
5. Push your branch (`git push --force-with-lease` after a rebase) and open the PR:
   - title in Conventional Commits format; it becomes the squash commit and drives the version;
   - body from [.github/pull_request_template.md](../../../.github/pull_request_template.md): What, Why, Impact, Tests (what you actually ran), Risks, `Closes #<issue>`.
6. If the change hits the [risk gate](../../../docs/development/workflow.md#risk-gate), say which rule in Risks. Do not add the `human-approved` label: the maintainer does.
7. Enable auto-merge: `gh pr merge <n> --auto --squash`. GitHub merges once the branch is up to date with `main`, required checks pass and all conversations are resolved.
8. Move the board ticket to In Review and link the PR: `kaneo task status MDS-<n> in-review`, `kaneo task link add MDS-<n> <pr-url>`.

Do not wait for checks. CI agents handle review comments and fixes.
