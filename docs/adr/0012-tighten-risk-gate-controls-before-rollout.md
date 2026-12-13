# ADR-0012: Tighten risk gate controls before rollout

Date: 2026-12-13

## Status

Accepted (maintainer decision in the autonomous V1 session, 2026-12-13)

Amends [ADR-0004](0004-merge-pull-requests-autonomously-behind-a-risk-gate.md).

## Context and problem

The risk gate review found that case variants, nested settings and alternative tool configuration names can escape the original path rules. The original Dependabot proof accepted a `web-flow` committer and a verified signature. The exception needs to establish that Dependabot also committed the change.

## Decision criteria

1. Require owner approval for the tool configuration variants described below.
2. Verify the author, committer and signature of every commit before allowing the Dependabot exception.
3. Keep approval bound to the exact reviewed head SHA, base ref and SHA, test merge SHA and risk metadata.

## Considered options

| Option | Benefits | Costs and risks |
| --- | --- | --- |
| Keep the initial implementation | No guard changes before rollout | Some tool configurations and GitHub-signed commits from other committers can qualify for a passing result |
| Tighten path matching and commit provenance | Covers nested tool configurations, case variants and writer-created commits | More PRs may require manual approval, including Dependabot PRs whose committer identity cannot be verified |

## Decision

Apply the stricter path and commit checks. Match paths case-insensitively. Keep repository-root rules for paths with a fixed location and match tool configurations at any depth where the tools can load them.

| Rule | Updated detection |
| --- | --- |
| Agent, hook and tool configuration | Directories `.lefthook/`, `.claude/`, `.codex/`, `.agents/`, `.grace/`, `mise/` and `.mise/`, including `.config/mise/`. Files `.mcp.json`, `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, any Lefthook configuration variant with a YAML, TOML, JSON or JSONC extension, `mise.toml`, `.mise.toml`, their environment and local variants, and `.tool-versions`. |
| Test and lint configuration | Match `biome.json` and `biome.jsonc` in nested directories as well as at the repository root. |
| Release and install | Include `tsdown.config.*` and `.pnpmfile.cjs`. Root package manifests and lockfiles with noncanonical casing require approval. |
| Unreadable input | A missing or incomplete patch, an incomplete file or commit list, or more than 250 commits requires approval. A pure rename can be evaluated from its paths. |

The existing npm minor and patch exception requires every commit in the PR to have `dependabot[bot]` as both GitHub author and committer, with a GitHub-verified signature. A missing or different identity or an unverified signature requires owner approval.

Approval applies to the exact head SHA that the maintainer reviewed. Immediately before adding `human-approved`, the maintainer verifies that the current head SHA equals the reviewed SHA. The protected workflow checks that the head SHA in the label event equals the current head SHA before it records approval. Before a manual merge, the maintainer confirms that the recorded approval applies to the reviewed SHA. If the head moves, the new SHA requires review and fresh approval. The PR update timestamp is excluded from the approval binding.

## Consequences

- Agent, hook, build and lint configuration changes require approval even when their paths use case variants.
- A GitHub-signed commit with a human or `web-flow` committer requires approval.
- The label event carries a revision but cannot identify which SHA the maintainer reviewed. The maintainer verifies that equality as part of approving and merging the PR.
- Run the platform probes in the [delivery workflow](../development/workflow.md#post-merge-dry-run) before requiring the check or enabling automated merges.

## Links

- [Risk gate implementation review](https://github.com/Nathandelenclos/motion-design-studio/pull/13#issuecomment-7664087056)
- [Lefthook configuration names](https://lefthook.dev/configuration/)
- [mise configuration locations](https://mise.jdx.dev/configuration.html)
