# ADR-0020: Confirm Studio voice generation once per narration plan

Date: 2026-12-13

## Status

Accepted (Nathan Delenclos, maintainer decision on MDS-74, 2026-12-13)

## Context and problem

`voice` is the first paid command Studio will expose. Two scenes with identical narration can share one provider call and still replace two WAV files and their metadata. A cached clip can replace an existing recording for free. Today [narration](../../src/narration/application/use-cases/generate-narration.ts) accepts replacements only in a terminal. [Studio](../../src/studio/server/apps.ts) tracks one revision per approval.

## Decision criteria

1. A person can review the total cost and every replacement before any effect. A stale or replayed approval authorizes nothing.
2. Concurrent callers share the project budget. The browser never receives provider credentials.
3. Reconnecting recovers progress within a launch without repeating paid work.

## Considered options

| Option | Consent | Spending and credentials | Reconnect |
| --- | --- | --- | --- |
| Submit one command per scene | Repeated prompts can leave a partially approved video. | Each command uses the server guard but reserves only its own share. | The browser must track which scenes it submitted. |
| Confirm one server plan | One prompt covers every target. Any change invalidates the plan. | The server reserves all distinct calls together and holds the credentials. | One invocation identifies the whole operation. |

## Decision

Add the existing [catalog](0009-define-commands-once-in-the-catalog.md) command `voice` to Studio's allowlist only. Use the launch's canonical project, configuration and default narration provider. Require [loopback access](0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md), exact `Host` and Studio `Origin`, the launch bearer token and bounded JSON on voice POSTs. Keep `voice` off [agent and MCP allowlists](0016-launch-one-configured-agent-from-studio.md). Provider and voice pickers, key storage and grant management are out of scope.

### Quote and confirm

With `estimateOnly`, read the saved script, validate cached clips and count the cost of each missing generation key once in USD micros. Neither the quote nor the preview contacts the provider, writes artifacts or changes spending. Show the configured budget less settled costs and open reservations. Disable paid execution for an unknown estimate or a missing, invalid or insufficient budget.

On the first execution request with a proposed `maxCost`, return `confirmation-required` for paid work or any replacement. Show the provider, operation, affected scenes, replacement paths, estimate, ceiling and remaining budget together. A cache hit needs no payment approval. Replacing either file of a pair still requires a person, even at zero cost. Cancel or Escape discards the challenge without executing.

Only the challenge response returns the opaque approval token. Keep the existing limit of 32 pending approvals per launch and two-minute expiry. Bind each approval to the complete plan.

- Identify the launch, canonical project, command and normalized input, including video and optional scene.
- Record the resolved provider and voice, script revision, generation keys, cache decisions, estimate and accepted ceiling.
- Include every target's project-relative WAV and metadata paths with both revisions or expected absences, even for new clips.

When the person confirms, resubmit the same input and ceiling with the token only in `X-Studio-Approval`. Consume it atomically before any effect. Reject expired, foreign, altered or replayed approvals, including concurrent reuse. Recompute the plan and compare all targets before reservation. Any mismatch requires a fresh quote and confirmation, even within the ceiling.

### Reserve and publish

Use the [spending guard](0008-call-providers-through-narrow-ports-with-user-held-keys-and-a-guarded-paid-call.md) in confirmed mode without a grant. Under the project lock, recheck the estimate against the accepted `maxCost` and current available budget, reject conflicting claims and [reserve the batch](../../src/spending/application/use-cases/reserve-paid-calls.ts) all at once. A refusal returns a typed reason and sends nothing. Release the lock before network access. Each distinct call needs its own permit. The guarded transport resolves credentials server-side at call time.

Keep CLI behavior unchanged. Unattended spending requires a grant, explicit ceiling and configured budget. Only a person at the terminal can approve CLI replacements.

[Recheck each pair](../../src/narration/infrastructure/node-narration-clips.ts) under lock at publication. Refuse stale writes. Settle reported usage even if publication fails or the charge falls below the ceiling. On failure or cancellation, stop further work and release unsent reservations. Propagate cancellation to the provider transport. If the provider may have received a request and billing is unknown, keep its claim against the budget for reconciliation. Never retry an uncertain call automatically.

### Report the outcome

The execution POST is authoritative. Send typed updates by invocation ID on authenticated `/api/events`. Coalesce intermediate phases or completed-clip counts. Emit one terminal outcome per invocation and ignore late updates. Distinguish failure, confirmed cancellation and uncertain billing. Report success only after publication and settlement.

Bound subscriber buffers. Keep the latest state per active invocation and a bounded set of recent outcomes in launch memory. Send this snapshot on reconnect. A disconnect neither cancels nor resubmits work. A restart discards notifications and approvals. Refresh video status, playback and budget on completion.

Limit voice responses and events to safe summaries, typed errors and project-relative output references. Trace only invocation metadata, decisions and outcomes. Omit tokens from events and traces. Never expose input text, absolute paths, keys, provider payloads or raw errors through these channels.

## Consequences

### Positive

One confirmation covers shared synthesis and independent file replacements. Another caller can consume budget while the dialog is open without causing overspending.

### Negative

A single changed target invalidates the whole approval. Publication is per clip. Earlier clips and charges can survive a later failure. Evicted notifications cannot establish whether a call was billed.

### Follow-up

Test replay, budget races, cached replacements, partial failure, redaction and reconnect with a fake provider. The server PR needs revision-bound `human-approved` review for `provider-keys`. The Script inspector follows MDS-67.

## Links

- [MDS-74, approved plan](https://kaneo.delenclosnathan.fr/dashboard/workspace/hwfxg1IlIOHQipYMDYIxd4pkk31S5T5m/project/f30qtd5fos7n267fz2fbtfzl/task/gdrrdun77bo4q17gatpm5ua4)
- [ADR-0018, launch-scoped render state](0018-queue-local-renders-per-studio-launch.md) and [ADR-0019, render worker lifetime](0019-supervise-each-studio-render-in-a-child-process.md)
