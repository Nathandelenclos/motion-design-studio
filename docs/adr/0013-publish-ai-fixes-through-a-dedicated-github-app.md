# ADR-0013: Publish AI fixes through a dedicated GitHub App

Date: 2026-12-13

## Status

Accepted (Nathan Delenclos, maintainer decision on MDS-5, 2026-12-13)

## Context and problem

The AI pilot reads pull request diffs to review code and suggest fixes. Pull request content can contain instructions aimed at the model. The change needs to trigger CI after a fix and preserve the maintainer's control of approval and the protected branches.

## Decision criteria

1. The model receives no repository credential or executable pull request code.
2. A trusted job can publish a checked patch on one authorized branch at one verified head.
3. The app commit triggers CI and cannot bypass the risk gate.

## Considered options

| Option | Credential and scope | CI after a fix |
| --- | --- | --- |
| Official Claude GitHub App with its default permissions | Contents, pull request, and issue write permissions | App commits can trigger CI |
| Dedicated GitHub App in a separate publisher job | Contents write for this repository. A protected job checks scope and publishes a conditional commit. | Confirm in the disposable pilot repository |
| Advisory review only | No branch writer | A maintainer applies any proposed patch |

## Decision

Use the dedicated GitHub App. Give it a short-lived installation token in an environment restricted to protected `main`. Keep that environment separate from provider authentication. The owner authorizes a branch and its exact head. The publisher applies deterministic path and revision checks before requesting a conditional commit. The maintainer reviews the result and starts the merge.

## Consequences

### Positive

The provider receives input and returns data. The publisher controls writes, and the existing risk gate and required checks retain their roles.

### Negative

GitHub installation tokens scope Contents permission to a repository. The protected publisher and branch and tag rules enforce the narrower write policy. The owner installs and maintains the app and its private key. The cost in CI minutes and subscription usage is unknown.

### Follow-up

Validate branch and tag rules, the commit condition, CI retriggering and the attempt budget in a disposable repository before the owner enables autofix.

## Links

- [Delivery workflow](../development/workflow.md#autonomous-review-fixes-and-merge)
- [ADR-0004](0004-merge-pull-requests-autonomously-behind-a-risk-gate.md)
- [ADR-0012](0012-tighten-risk-gate-controls-before-rollout.md)
- [GitHub App installation access tokens](https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app)
