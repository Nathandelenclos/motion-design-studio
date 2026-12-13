# ADR-0019: Supervise each Studio render in a child process

Date: 2026-12-13

## Status

Accepted (Nathan Delenclos, maintainer decision on MDS-80, 2026-12-13)

This proposal amends [ADR-0018](0018-queue-local-renders-per-studio-launch.md) only to define when a Studio render worker has finished cleaning up.

## Context and problem

The queue dispatches the next job as soon as `RenderJobRenderer.render` settles. In Remotion 4.0.549, `selectComposition` can reject while a page or server is still opening or closing. Cancellation can reject `renderMedia` while FFmpeg is running or temporary files remain. The public API exposes no promise for all that cleanup. MDS-80 paused the adapter at this point.

## Decision criteria

1. Keep the target and the only slot until job processes stop and staging is gone, including after a crash or cancellation.
2. Let Studio stop a stuck render without terminating the server. Keep publication and credentials under the parent's control.
3. Preserve the CLI contract and the existing render network restrictions.

## Considered options

| Option | Evidence of cleanup | Stop and publication | Compatibility and cost |
| --- | --- | --- | --- |
| Wait in process | A delay after rejection cannot prove cleanup. | Cooperative stop only. Studio publishes. | Reuses the current renderer. |
| Node `worker_threads` | Thread exit leaves native subprocesses unaccounted for. | Termination stops the thread. Studio publishes. | Shares the server process and loads a new JS runtime. |
| Upgrade Remotion | No verified version offers the required guarantee. | Depends on upstream cancellation. Studio can still publish. | Requires CLI and network policy regression tests. |
| Fork per job | The parent can observe exit, check descendants and remove staging. | The parent can force termination and alone publishes. | Adds startup cost without changing the CLI or dependencies. |

## Decision

Use Node's `child_process.fork` once per dispatched Studio job behind the [renderer port](../../src/render/application/ports/render-job-renderer.ts). Keep supervision in render infrastructure under [ADR-0002](0002-organize-code-in-bounded-contexts-with-clean-layers.md). Share composition preparation and staged rendering with the CLI. The CLI still runs in process and keeps its progress, numbered exports and result.

### Launch and messages

The parent fixes the Node executable, packaged worker entry point, argument arrays and canonical working directory. Use no shell or inherited Node flags. Allow only a trusted search path, required locale settings and job-local temporary paths in the environment. Never pass launch credentials, approvals or provider keys. Send validated job data over private IPC. The child owns a unique staging directory reserved by the parent, including scratch files.

Validate bounded IPC messages against the active worker and job. Forward progress only for known pre-publication phases, with measured counts and percentages when available. Ignore stale progress. Require one result. On failure accept only a known code and an optional validated failing frame. Reject malformed results and discard raw diagnostics. A message cannot choose a destination, signal a PID or authorize publication.

Keep [ADR-0007](0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md)'s loopback API and CSPs and [ADR-0016](0016-launch-one-configured-agent-from-studio.md)'s agent restrictions. Apply [ADR-0015](0015-restrict-browser-network-access-during-renders.md)'s proxy during selection and rendering and validate Node media sources. A network refusal prevents publication.

### Stop, publish and release

1. If cancellation wins, signal Remotion and send `SIGTERM` to the worker's dedicated POSIX process group, including the worker. After five seconds send `SIGKILL` to surviving job processes. Apply the same escalation to any remaining groups after failure or completion.
2. Wait for worker exit on every path after spawn. Remotion launches Chromium in a separate POSIX group. Track ownership at launch and verify each group has disappeared (a group probe returns `ESRCH`). A message, IPC disconnect or successful signal delivery cannot establish cleanup.
3. Only a validated success, clean exit and verified staged file permit the parent to call `beginPublication()`. If it returns false, discard the output. Otherwise invoke the injected publisher in the parent and preserve its actual outcome even if cancellation arrives later.
4. The parent removes staging after exit and any publication attempt. Settle the port only after cleanup. Reject with the exact `signal.reason` only for confirmed cancellation. Preserve independent failures. While cleanup is uncertain, retain the slot and target. After ten seconds [shutdown](../../src/render/application/render-job-queue.ts) returns `cleanup-pending` and keeps admission closed. The deadline only bounds the caller's wait.

## Consequences

### Positive

Remotion can reject early without handing the slot to another job. A worker crash cannot authorize publication.

### Negative

Each job starts Node and loads the renderer. The latency and memory costs are unknown. The child retains the user's OS permissions. Windows lacks Node's POSIX group signalling. A failed cleanup can stall the queue indefinitely.

### Follow-up

Before enabling the adapter on a platform, demonstrate reliable ownership and exit checks for Chromium and FFmpeg, including cancellation during launch and forced termination. Keep it disabled where those checks are unavailable. Test stale IPC, both publication races and delayed staging removal past shutdown. MDS-81 owns publication guards. The worker implementation requires `human-approved`.

## Notes

Maintainer decision (autonomous session, 2026-12-14), MDS-80.

Step 2 describes tracking Chromium in a separate POSIX process group. In [PR #77](https://github.com/Nathandelenclos/motion-design-studio/pull/77) (MDS-80 PR 2 part 2), the worker keeps Chromium and FFmpeg in its own group. The worker wraps `child_process.spawn` and `process.kill` in `src/render/infrastructure/render-worker-process-group.ts` and refuses destructive signals to unverified groups. The supervisor's identity-verified group stop therefore covers Chromium descendants.

The Studio adapter stays disabled until the Follow-up checks pass with native Chromium and FFmpeg processes, including verified forced termination on macOS and Linux.

## Links

- [MDS-80 plan and stop condition](https://kaneo.delenclosnathan.fr/dashboard/workspace/hwfxg1IlIOHQipYMDYIxd4pkk31S5T5m/project/f30qtd5fos7n267fz2fbtfzl/task/xc7kyxxvpyzy8kcd7ojmuvhw)
- Remotion 4.0.549 [selection](https://github.com/remotion-dev/remotion/blob/v4.0.549/packages/renderer/src/select-composition.ts#L223-L296), [cancellation](https://github.com/remotion-dev/remotion/blob/v4.0.549/packages/renderer/src/succeed-or-cancel.ts#L11-L29), [cleanup](https://github.com/remotion-dev/remotion/blob/v4.0.549/packages/renderer/src/render-media.ts#L1025-L1080) and [browser group](https://github.com/remotion-dev/remotion/blob/v4.0.549/packages/renderer/src/browser/BrowserRunner.ts#L188-L196)
- Node [detached processes](https://nodejs.org/api/child_process.html#optionsdetached) and [signal handling](https://nodejs.org/api/process.html#processkillpid-signal)
