# ADR-0016: Launch one configured agent from Studio

Date: 2026-12-13

## Status

Accepted (Nathan Delenclos, autonomous session, 2026-12-13)

This proposal amends [ADR-0007](0007-expose-commands-to-the-studio-through-a-loopback-api-with-a-launch-token.md) and [ADR-0009](0009-define-commands-once-in-the-catalog.md) only for confirmation of an agent start.

## Context and problem

Studio lists open frame comments but cannot start the user's agent. A browser launch could expose the user's files and accounts to a malicious page or to instructions planted in a comment.

## Decision criteria

1. Let the person choose the agent and review the initial prompt before each launch.
2. Show progress, permission requests, a stop control and file changes in Studio.
3. Preserve Studio and catalog access checks. Bound process lifetime and output.

## Considered options

| Option | Launch and disclosure | Control and review | Exposure and cost |
| --- | --- | --- | --- |
| Keep the terminal workflow | The user copies comments and starts the CLI. | Permissions, output and Git review stay in the terminal. | No browser launch path. |
| One Agent Client Protocol (ACP) session | Studio previews the request and asks before launch. | The panel relays permissions, streams output and shows edits. | Studio must supervise the process. |

## Decision

Choose one ACP session per Studio server. It keeps review in the panel and gives Stop a single process tree to target.

### Confirm the launch

Keep the [separate preview](0006-host-the-studio-in-a-custom-spa-with-a-preview-compiled-by-rspack.md), both CSPs and the [owner-only start file](0014-print-the-protected-studio-start-file-link.md). Bind to `127.0.0.1`. Guard against DNS rebinding by matching `Host` to the exact launch address and port before routing. Require the launch bearer token on every API request. For CSRF protection, require the exact Studio `Origin` on agent POSTs, reject missing or null origins, accept only bounded JSON and leave CORS disabled.

Expose session controls only through Studio's catalog. The first `POST /api/commands/agent-start` returns a challenge without spawning. Show the agent, project, request and open comments. Warn that the agent can use the person's account outside the catalog and incur charges. The person must select **Start agent** to resubmit with `X-Studio-Approval`. Consume it once within two minutes. Before spawning, reject replay or changes to the launch, project, agent configuration, normalized request or comment revision.

### Supervise the session

Read the user's configuration outside the project. Map only Claude Code or Codex to its installed ACP adapter with a trusted absolute executable path and fixed arguments. Fail closed if unavailable. Spawn without a shell in the canonical project folder. Neither browser nor project supplies process options. Allow only home, locale, a trusted search path and the agent's explicitly assigned credentials. Exclude the launch token and other provider keys.

Reserve the session atomically before spawning. Reject concurrent starts until exit. Bind message, permission and stop commands to the launch and session ID. Relay each ACP permission request with its target and effect. Deny by default and accept a one-time answer only for that pending request.

Stream validated updates as server-sent events over authenticated `fetch` on `/api/events`. Render plain text, discard raw diagnostics and redact known secrets. Log session IDs, times, decisions and outcomes without payloads or credentials.

Stop after 30 minutes or 1 MiB of combined stdout and stderr. Either limit, **Stop**, loss of the controlling stream or server shutdown cancels the ACP turn and pending permissions. Terminate the process tree and force remaining children to exit after five seconds. Report uncertain cleanup and never restart automatically.

### Keep data separate from authority

Read the selected video's open comments through `comments`. Serialize the confirmed snapshot as JSON in a separate ACP text block labelled untrusted data over stdin. Never interpolate comments into arguments or shell text. Framing cannot prevent prompt injection. Comments, preview messages and agent output grant no permissions.

Offer only project-scoped MCP reads (`script`, `status`, `costs`), narrowed by the user's external allowlist for both discovery and dispatch. No session controls, writes or spending through MCP. Keep `render` and `check` off Studio and agent allowlists under [ADR-0015](https://github.com/Nathandelenclos/motion-design-studio/blob/74a5dcdbdfe1005fe671279f0c93643ceb3d3d39/docs/adr/0015-restrict-browser-network-access-during-renders.md). Installed skills and CLI calls retain ADR-0009's revision and spending rules.

## Consequences

### Positive

The person can review edits even after cancellation. A separate read-only adapter compares project-scoped `git diff` and status before launch and after exit, with external diff helpers and text conversion disabled. Show bounded plain-text diffs for staged and unstaged changes, list untracked paths and flag prior edits. If Git data is missing or edits overlap, report that attribution is uncertain.

### Negative

The agent runs with the user's OS permissions. Studio cannot sandbox it, restrict its own tools or network access, or cap its provider bill. It may read files outside the project or send data to its provider. Stop cannot undo edits or remote calls. Automatic rollback, a general terminal and remote sessions are out of scope.

### Follow-up

Test a confirmed run and a dirty worktree with a fake ACP agent. Verify zero spawns for forged, stale or concurrent starts, literal delivery of hostile comments, denied permissions and cleanup on limits or disconnect. The implementation requires `human-approved` for code execution.

## Links

- [MDS-32](https://kaneo.delenclosnathan.fr/dashboard/workspace/hwfxg1IlIOHQipYMDYIxd4pkk31S5T5m/project/f30qtd5fos7n267fz2fbtfzl/task/ii97paadyh8y4ut33en5pj2q)
- [ACP transport](https://agentclientprotocol.com/protocol/v1/transports) and [turn cancellation](https://agentclientprotocol.com/protocol/v1/prompt-turn)
