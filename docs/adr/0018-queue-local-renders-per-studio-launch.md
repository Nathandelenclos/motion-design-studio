# ADR-0018: Queue local renders per Studio launch

Date: 2026-12-13

## Status

Accepted (Nathan Delenclos, maintainer decision on MDS-65, 2026-12-13)

## Context and problem

The CLI waits for `render` to finish and chooses a free export name. Studio needs to return control while the video renders, let the user queue another video and show the outcome after a browser reconnect. A queued job may wait long enough for an existing export to change after the user confirms its replacement.

[ADR-0007](0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md) anticipates a job ID, progress events and cancellation. [ADR-0015](0015-restrict-browser-network-access-during-renders.md) and [ADR-0016](0016-launch-one-configured-agent-from-studio.md) keep renders off the Studio and agent allowlists because scene code runs with incomplete network isolation. Studio will expose render start when MDS-82 adds the Studio commands.

## Decision criteria

1. A restart cannot resume a render or reuse an overwrite approval from a previous launch.
2. One launch runs at most one job at a time. Reconnecting clients can recover the same queue and recent outcomes.
3. Cancellation and publication have an unambiguous order. A failed or canceled job preserves the previous export.
4. Keep the CLI contract and avoid storing job data beyond the time Studio needs it.

## Considered options

| Option | Restart and authority | Scheduling and reconnect | Publication and cancellation | Storage and CLI |
| --- | --- | --- | --- | --- |
| In-memory FIFO per launch | A new launch starts empty. | One server owns the slot and the live snapshot. | The same owner decides which operation wins. | Bound the queue and recent results in memory. The CLI stays independent. |
| Durable jobs | Mark interrupted jobs on startup and require a fresh request before running them again. | Clients can recover older results. Writers must coordinate job ownership. | Recovery must reconcile saved job state with files if the process exits between writes. | Maintain a store, retention policy and recovery logic. The CLI can stay independent. |

## Decision

Choose the in-memory FIFO. A browser reconnect needs the running server's state. Keeping jobs across launches adds recovery work without permission to resume them.

### Ownership and lifetime

The `render` context owns the queue. Studio creates one instance for the launch and its canonical project root. All tabs share it. Bound queued jobs and recent results separately. Reject a start when the queue is full and evict the oldest terminal results first. Never evict active jobs.

Reserve the target and enqueue in one operation. Reject a duplicate target while its job is queued, rendering or awaiting cancellation. Run distinct targets in arrival order. Hold the single execution slot through worker cleanup. Reuse `RenderVideoUseCase` and the renderer port. The synchronous CLI keeps its result and numbered exports.

The rendering job and queued jobs survive a disconnect. On shutdown, stop admission, drop queued jobs, request cancellation of the rendering job and await cleanup. A new launch gets fresh credentials and an empty queue, even after a crash. Never replay a job or infer its outcome from a file left on disk.

### Job lifecycle

A successful start returns a launch-scoped job ID. It confirms admission only.

| State | Meaning and transitions |
| --- | --- |
| queued | Wait for the slot. Dispatch moves the job to rendering. Cancellation moves it directly to canceled without starting a worker. |
| rendering | The job owns the slot. It can fail, complete after publication or enter cancel requested if cancellation wins. |
| cancel requested | Signal Remotion, skip subsequent stages and wait for cleanup before reporting canceled. |
| canceled | Terminal. The job did not publish. |
| failed | Terminal. Report the failure and preserve the previous export. |
| complete | Terminal. Return the published project-relative media path. |

Repeated cancels have no further effect. Ignore late worker callbacks. A terminal result never changes.

Track preparation, bundling, browser download when needed, rendering, encoding and publication as phases. Report actual frame counts and totals, accounting for GIF sampling, and a percentage when known. A failure carries a stable code, a safe message and the phase. Include the failing frame only when the renderer identifies it. The last progress update cannot establish which frame failed. Keep raw diagnostics, stack traces and absolute paths out of job state, events and logs.

### Overwrite approval and publication

Accept only a validated video slug for a start. Use the video's saved MP4 or GIF settings. Derive a fixed media target under `videos/<slug>/out/` and its receipt under `videos/<slug>/render-receipts/`. Reject caller-supplied paths, process options, traversal and links that take inputs, assets or outputs outside the canonical project. Recheck paths at execution and publication. If the target changes, require a new request.

Prepare without running project code or writing files. Record each target's revision or expected absence. If either file exists, return the shared `confirmation-required` response with the affected paths and revisions. Follow [ADR-0009](0009-define-commands-once-in-the-catalog.md) and bind the one-use `X-Studio-Approval` header to the launch, project, command, normalized input and target revisions. Before enqueueing, compare the current revisions with the approved ones and reject an expired, replayed or mismatched approval. Consume the approval once and retain only the expected revisions as evidence for publication. Together with duplicate active target rejection, this removes the need for a separate start nonce.

Render to temporary files. Serialize cancellation and entry into publication for each job.

- If cancellation wins, discard staged files during cleanup. Never enter publication.
- If publication wins, a later cancel waits for the actual outcome, complete or failed.

Immediately before writing, recheck both revisions or expected absences. A conflict fails the job and requires a fresh request and any applicable confirmation. Create absent media exclusively or replace approved media atomically. Preserve the previous media on failure. Invalidate any obsolete receipt so only a receipt matching the published bytes can establish freshness.

### Studio access and network limits

The exception to ADR-0015 and ADR-0016 covers only Studio-initiated jobs in trusted local projects. Under ADR-0007, expose three Studio-only catalog commands for both discovery and dispatch. `render-start` runs code and writes project files, `render-cancel` accepts a job ID from this launch and `render-queue` reads the snapshot. Reject foreign job IDs. Keep raw `render` and `check` unavailable to Studio and agents. Grant agents no queue access.

Keep loopback binding, exact `Host`, the launch bearer token and bounded JSON. Require the exact Studio `Origin` on all three commands. [Preview messages](0006-host-the-studio-in-a-custom-spa-with-a-preview-compiled-by-rspack.md) affect display only. Send coalesced, versioned progress on authenticated `/api/events`. Read a fresh snapshot on reconnect. Keep launch credentials, approval tokens and provider keys out of worker inputs, including inherited environment variables, and out of events and logs.

Keep ADR-0015's loopback proxy for composition selection and frame rendering. Forward only GET and HEAD to the bundle origin. Refuse CONNECT and WebSocket upgrades. Validate off-thread video sources and Node media downloads against staged bundle assets or inline data. The first network refusal stops the render and prevents publication.

Keep Chromium's DNS restrictions, disabled QUIC and restriction on non-proxied WebRTC UDP. Chromium can suppress DNS and WebRTC attempts without reporting a destination. WebRTC coverage across transports and platforms remains unverified. A scene can handle a failed WebTransport connection and still finish. Node build-time code, browser provisioning and encoding retain their OS permissions.

## Consequences

### Positive

The user can close a tab and recover progress from the same launch. A new Studio process cannot silently restart a render or reuse a previous confirmation.

### Negative

Restart loses queued jobs, any rendering job and job history. A crash can leave temporary files. V1 has no cross-process lock. Another Studio launch or a CLI render can run at the same time, compete for resources or change an output between a revision check and a write. The browser controls leave the network gaps described above.

### Follow-up

If overlapping renders on one computer cause problems, coordinate Studio launches and CLI renders with an owner-only lock outside the project. Hold it through cleanup and require explicit recovery when ownership is uncertain.

| Ticket | Scope |
| --- | --- |
| MDS-65 | Add the bounded queue and recent results. Test FIFO order, the single slot, duplicate rejection and restart with a fake renderer. |
| MDS-80 | Add progress, safe failures and cancellation. Test all six states and both cancellation orderings. |
| MDS-81 | Guard publication. Test stale and replayed approvals, escaping paths, receipt validity and preservation of previous bytes. |
| MDS-82 | Expose the Studio commands, client and events. Test access checks and reconnect. Update the design system and wireframes together. |

The [risk gate](../development/workflow.md#risk-gate) applies to all four tickets. The Render screen follows separately in MDS-75.

## Links

- [MDS-65, approved plan and maintainer decision](https://kaneo.delenclosnathan.fr/dashboard/workspace/hwfxg1IlIOHQipYMDYIxd4pkk31S5T5m/project/f30qtd5fos7n267fz2fbtfzl/task/jze37pvotxk2lnb1p5wxe7sr)
- [Render use case](../../src/render/application/use-cases/render-video.ts), [Remotion renderer](../../src/render/infrastructure/remotion-video-renderer.ts) and [network policy](../../src/render/infrastructure/render-network.ts)
