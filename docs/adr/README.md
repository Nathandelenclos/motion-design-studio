# Architecture decision records

One file per durable decision that is costly to undo: `docs/adr/NNNN-title-in-kebab-case.md`, numbered in order.

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](0001-build-on-node-typescript-and-remotion-in-one-npm-package.md) | Build on Node, TypeScript and Remotion in one npm package | Accepted |
| [0002](0002-organize-code-in-bounded-contexts-with-clean-layers.md) | Organize code in bounded contexts with clean layers | Accepted |
| [0003](0003-store-projects-as-json-data-and-tsx-scenes.md) | Store projects as JSON data and TSX scenes | Accepted |
| [0004](0004-merge-pull-requests-autonomously-behind-a-risk-gate.md) | Merge pull requests autonomously behind a risk gate | Accepted, amended by [ADR-0012](0012-tighten-risk-gate-controls-before-rollout.md) |
| [0005](0005-require-up-to-date-branches-with-auto-merge.md) | Require up-to-date branches with auto-merge | Accepted |
| [0006](0006-host-the-studio-in-a-custom-spa-with-a-preview-compiled-by-rspack.md) | Host the studio in a custom SPA with a preview compiled by Remotion's Rspack bundler | Accepted |
| [0007](0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md) | Expose commands to the studio through a loopback API with a per-launch token | Accepted |
| [0008](0008-call-providers-through-narrow-ports-with-user-held-keys-and-a-guarded-paid-call.md) | Call providers through narrow ports, with user-held keys and a guarded paid call | Accepted |
| [0009](0009-define-commands-once-in-the-catalog.md) | Define commands once in the catalog | Accepted |
| [0010](0010-bake-physics-with-rapiers-deterministic-build-and-replay-it-by-frame.md) | Bake physics with Rapier's deterministic build and replay it by frame | Accepted |
| [0011](0011-synthesize-openai-narration-over-the-realtime-api-on-nodes-built-in-websocket.md) | Synthesize OpenAI narration over the Realtime API on Node's built-in WebSocket | Accepted |
| [0012](0012-tighten-risk-gate-controls-before-rollout.md) | Tighten risk gate controls before rollout | Accepted |
| [0013](0013-publish-ai-fixes-through-a-dedicated-github-app.md) | Publish AI fixes through a dedicated GitHub App | Accepted |
| [0014](0014-print-the-protected-studio-start-file-link.md) | Print the protected Studio start-file link | Accepted |
| [0015](0015-restrict-browser-network-access-during-renders.md) | Restrict browser network access during renders | Accepted |
| [0016](0016-launch-one-configured-agent-from-studio.md) | Launch one configured agent from Studio | Accepted |
| [0017](0017-vendor-geist-and-geist-mono-for-the-studio-ui.md) | Vendor Geist and Geist Mono for the Studio UI | Accepted |
| [0018](0018-queue-local-renders-per-studio-launch.md) | Queue local renders per Studio launch | Accepted |
| [0019](0019-supervise-each-studio-render-in-a-child-process.md) | Supervise each Studio render in a child process | Accepted |
| [0020](0020-confirm-studio-voice-generation-once-per-narration-plan.md) | Confirm Studio voice generation once per narration plan | Accepted |

## Lifecycle

- `Proposed`: written by an agent or a contributor, open for discussion.
- `Accepted`: a maintainer confirmed the decision. Record who and when.
- `Superseded by ADR-NNNN`: a later ADR made another decision. The new ADR says `Supersedes: ADR-NNNN`.
- `Deprecated`: the subject no longer exists.

An accepted ADR is never rewritten. Only clearly wrong, non-semantic metadata may be fixed. Any change of decision is a new ADR.

## Writing rules

- One decision per ADR, stated as an action in the title.
- State the problem before the options, and the criteria before the comparison.
- List only options that were really considered, with the same grid for each.
- Consequences include costs and risks, not only gains.
- Mark unknown figures as unknown. Do not backdate.

## Template

```md
# ADR-NNNN: <decision stated as an action>

Date: YYYY-MM-DD

## Status
Proposed | Accepted (<who>, <date>) | Deprecated | Superseded by ADR-NNNN

## Context and problem
<observed state, problem, constraints, out of scope>

## Decision criteria
<ordered, verifiable criteria, defined before the comparison>

## Considered options
### <option>
<description, pros, cons, risks, evidence>

## Decision
<chosen option and reasons tied to the criteria>

## Consequences
### Positive
### Negative
### Follow-up

## Links
```
