# Parallel delivery

The goal is to run as many tickets at once as the dependency graph allows. Three things limit it: dependencies between tickets, merge conflicts, and the maintainer's plan approvals. Machine power is not the limit.

## Waves

The orchestrator reads "Depends on" and "Touched areas" on each ticket and groups ready tickets into waves:

- a ticket enters a wave when all its dependencies are merged;
- two tickets that touch the same area, or that both change the project file format, never share a wave;
- the plans of a wave are written together and approved in one pass.

Parallelism does not shorten the critical path. Only smaller tickets on that path do.

## Contracts first

Parallel work only fits together when the contracts are fixed before the implementations:

- each provider port (voice, music, sound effects, LLM) ships with a shared contract test suite; each adapter is done when it passes that suite against a recorded fake of the provider;
- request and response schemas live in shared zod modules, and the studio client takes its types from the catalog's Zod schemas ([ADR-0007](../adr/0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md)), so a mismatch fails the type check;
- the AI tool catalog (schemas and execution) is fixed before the MCP server, the chat and the charts use it;
- code is organized by feature: a ticket works in its own folder and registers itself with one line.

## Agents and worktrees

- An orchestrator session delegates each ticket to one implementation agent working in its own git worktree.
- At most 4 implementation agents run at once. Beyond that, the shared subscription rate limits and the maintainer's review load become the bottleneck.
- Each worktree is isolated: studio port derived from the worktree name, its own example project and render cache, shared pnpm store.
- Locally, agents run targeted tests only. Full renders and end-to-end suites run in CI: a Remotion render starts a headless Chromium per worker and four agents rendering at once would saturate a laptop.
- Implementation runs locally because the Grace conventions are only reachable from the maintainer's machine. Review, fixes and merge run in CI.

## Integration on main

- **Up-to-date branches.** Two PRs can each be green and still break `main` once combined. Branch protection requires each PR to pass CI on top of the latest `main` before auto-merge lands it. Outdated PRs with auto-merge enabled are rebased automatically ([ADR-0005](../adr/0005-require-up-to-date-branches-with-auto-merge.md)). CI runs on `pull_request` and `push` events.
- **Project format.** Only one PR that changes the project file format (and its upgrade code) is open at a time.
- **Lockfile.** `autofix` resolves `pnpm-lock.yaml` conflicts by rebasing and running `pnpm install`.
- **Rebase, never merge `main` into a branch.**

## CI throughput

- Jobs run in parallel: lint, type check, unit tests, short render tests, Playwright split in shards. `gate` aggregates them.
- A `changes` job filters by path: a docs-only PR skips the render tests.
- GitHub allows 20 concurrent jobs on the free plan. A new push cancels the previous run of the same workflow on the same branch.

## Escalations

More parallel work means more `needs-human` escalations. They land in the "Blocked" column; handle them before approving the next wave.
