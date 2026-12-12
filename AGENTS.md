# AGENTS.md

Instructions for coding agents (Claude Code, Codex) working on motion-design-studio. Human contributors: see [CONTRIBUTING.md](CONTRIBUTING.md).

## Project

motion-design-studio lets coding agents make motion design videos as code: theme, script, voice-over, music, 2D and 3D scenes, rendered with Remotion and Three.js. It ships as a CLI and a local studio, with skills, an MCP server, a studio agent bridge and a built-in chat. Apache-2.0. Scope and decisions taken so far: [docs/product/vision.md](docs/product/vision.md).

## Workflow

Read [docs/development/workflow.md](docs/development/workflow.md) before starting a ticket and follow its gates:

1. Write the plan as the first comment on the ticket. Do not write code before the maintainer approves it.
2. Write an ADR when the plan calls for one ([docs/adr/README.md](docs/adr/README.md)). Only the maintainer accepts it.
3. Implement in your own git worktree, on a short-lived branch from `main`.
4. Before the PR: tests green, Grace validation recorded, diff checked against the plan.
5. Open the PR with a Conventional Commits title, then enable auto-merge (`gh pr merge --auto --squash`).

Skills for these steps live in `.agents/skills/` (`.claude/skills` links to the same folder):

- [mds-ticket](.agents/skills/mds-ticket/SKILL.md): read the ticket, prepare Grace, post the plan, stop until approval.
- [mds-adr](.agents/skills/mds-adr/SKILL.md): write a `Proposed` ADR and update the index.
- [mds-ship](.agents/skills/mds-ship/SKILL.md): tests, Grace review, diff against the plan, PR from the [template](.github/pull_request_template.md), auto-merge.

Board commands (`kaneo`) read `KANEO_PROFILE` and `KANEO_WORKSPACE` from `mise.toml`. The board project key is `MDS`. Never run `kaneo profile use`.

## Rules

- English for everything committed: code, docs, ADRs, commit messages, PRs, issues, release notes.
- Pick the technology best suited to the need, not the maintainer's usual stack. Record durable choices in an ADR.
- Write tests with the code, first when possible. Every new function, command and component is covered.
- Never weaken tests: no deleted test, no `.skip` or `.only`, no lowered threshold.
- No new dependency, migration of the project file format, CI change or environment file change unless the approved plan says so.
- Changes hitting the [risk gate](docs/development/workflow.md#risk-gate) need the maintainer's `human-approved` label. Say so in the plan.
- Parallelism: up to 4 implementation agents at once, each in its own git worktree. Full renders and end-to-end suites run only in CI; locally, run targeted tests and short renders only.
- Never commit, print or log secrets, including provider API keys in fixtures, renders or snapshots. Tests use fake providers, never real API calls.
- Rebase on `main`; never merge `main` into a branch. Force-push only your own branch, with `--force-with-lease`.

## Grace

Maintainer agents get architecture and code conventions from the Grace MCP server:

- before code: `grace_prepare_task` with the talents the ticket touches;
- before the PR: `grace_review`, then `grace_record_validation`.

Grace rules take precedence over conventions inferred from the code. The Grace project is set up by a `Workflow` ticket.

## Commands

No code yet. The skeleton ticket fills this section.
