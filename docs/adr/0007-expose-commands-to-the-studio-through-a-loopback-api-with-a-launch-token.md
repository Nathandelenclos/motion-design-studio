# ADR-0007: Expose commands to the studio through a loopback API with a per-launch token

Date: 2026-12-12

## Status

Proposed

## Context and problem

The studio app ([ADR-0006](0006-host-the-studio-in-a-custom-spa-with-a-preview-compiled-by-rspack.md)) runs in the user's browser and needs project data, renders and agent sessions. The server that answers it runs on the user's machine with the user's rights: it writes project files, starts paid provider calls, renders, and starts the user's coding agent. Any web page open in the same browser, any device on the same network and the scene code of the preview can try to reach it.

Observed state:

- [ADR-0002](0002-organize-code-in-bounded-contexts-with-clean-layers.md) puts Hono routes generated from the catalog in `src/studio/server/`. `docs/development/parallel-delivery.md` said the web client uses the typed Hono RPC client, whose types come only from chained route definitions. Both cannot hold.
- [ADR-0003](0003-store-projects-as-json-data-and-tsx-scenes.md) limits what the studio writes to script text, comments and render settings.
- The [vision](../product/vision.md#security-rules) keeps provider keys out of files, logs and responses, and lets the agent bridge start only the configured agent.
- The maintainer decided on MDS-14 (2026-12-12): a per-launch token from the first version, loopback only without a `--host` flag, and client types derived from the catalog's Zod schemas.

Out of scope: the catalog format (MDS-29), the internals of the agent bridge, any hosted or multi-user mode, and a process that already runs as the same OS user with access to the user's files, which can read the project and run the CLI without this API.

## Decision criteria

In order:

1. Least authority. A caller that passes the access checks can only run catalog commands under their cost and confirmation policy. It chooses no path, executable or argument outside a command's schema.
2. One definition per operation (criterion 2 of ADR-0002). No second list of routes or schemas.
3. A web page, a network device or scene code cannot run a command or read project data, and each control has a test.
4. Client and server types cannot drift: a mismatch fails the type check.
5. No runtime dependency beyond ADR-0001.

## Considered options

### Option 1: generic file and process endpoints

`GET` and `PUT` on a file path, `POST /render`, `POST /agent` with free parameters, as most dev servers do. It is the smallest server. It fails criterion 1: a caller that passes the checks writes any project file, scene code and `AGENTS.md` included, and starts processes with its own arguments. It fails criterion 2: operations exist outside the catalog and skip its cost and confirmation policy.

### Option 2: hand-written chained Hono routes with the `hc` client

Routes written by hand in `src/studio/server/` and client types inferred by `hc`. It meets criterion 4 without extra work. It fails criterion 2: every command is listed in the catalog and again in the route chain, against the generated routes of ADR-0002. Criterion 1 then depends on each hand-written route.

### Option 3: routes generated from the catalog, client types derived from its Zod schemas

One `POST` route per command, generated from the catalog. The app has one client module typed from the catalog's schemas. It meets criteria 1, 2 and 5. It meets criterion 4 with type-only imports, which we maintain ourselves instead of `hc`.

## Decision

Option 3, with the rules below.

### Listeners

The server opens two listeners on `127.0.0.1`, with no `--host` flag:

- the studio listener serves the SPA and the API;
- the preview listener, on another port and so another origin, serves the preview bundle and project assets read-only. It has no API route and never sees the token.

`@hono/node-server` must receive `hostname: '127.0.0.1'`. Without it, the spike's server bound to `::` and answered on the LAN address.

### API

| Route | Purpose |
| --- | --- |
| `POST /api/commands/<name>` | Runs one catalog command. The server validates the JSON body with the command's Zod schema and enforces its cost and confirmation policy |
| `GET /api/commands` | Lists the commands with their JSON Schemas (`z.toJSONSchema`), which the app uses for forms |
| `GET /api/events` | One server-sent event stream: file changes, job progress, agent session updates |

- `GET` never changes state.
- **Files.** There is no generic read or write endpoint. The app reads project data through commands and writes only what ADR-0003 allows. A command resolves paths, symbolic links included, and refuses any path outside the project folder. Writes are atomic and carry the hash of the version they edited; the server refuses a stale write, which covers an agent editing the same file.
- **Render.** A command starts a render and returns a job id. Progress arrives on the event stream. Cancel is a command.
- **Agent bridge.** Commands start, message and cancel an agent session. No request carries an executable, arguments or a working directory. The server starts only the configured agent through its ACP adapter in the project folder, and no command changes that configuration. The agent's permission requests go to the user in the studio. After a cancel with an uncertain result, the server starts nothing again by itself.
- **Confirmation.** A paid call or an overwrite runs only with a single-use confirmation that the user gave in the studio for this command and this input. The server checks it against the command's policy and the budget. Text in project files, comments or agent output never grants it.
- **Client types.** The client module of `src/studio/app/` takes its types from the catalog's Zod schemas through type-only imports, which the build erases, so rule 4 of ADR-0002 holds.
- **Trace.** The server records each accepted or refused command (time, command, decision) in `.mds/`, without inputs, keys or the token.

### Access checks

On every API request, in this order. A check that fails or cannot run refuses the request, and the server starts no other service to recover.

1. The `Host` header is `127.0.0.1:<port>` or `localhost:<port>`.
2. An `Origin` header, when present, is the studio origin. This applies to every method and content type.
3. `Authorization: Bearer <token>` matches the token of this launch: 32 random bytes, compared in constant time.
4. A `POST` body is `application/json`.

Neither listener sends a CORS header. Hono's `csrf()` does not replace check 2: it validates form content types only, and in the spike it let a cross-site JSON `POST` through.

The CLI opens the studio URL with the token in the fragment. The app keeps it in `sessionStorage`, removes it from the address bar and sends it in the header. The token is never a cookie: cookies are scoped by host and not by port, so the preview origin could send it. The app reads the event stream with `fetch`, because `EventSource` cannot send the header.

The app renders script text, comments, agent output and frame messages as text, never as HTML. Its Content Security Policy allows scripts and connections from its own origin and frames from the preview origin only.

### Flows and trust boundaries

A bounded context or a module is not a trust boundary. These passages are, each with what authenticates or validates it:

1. Studio app to studio listener: the four access checks, then the command's Zod schema.
2. Preview frame to preview listener: read-only static files. Preview frame to studio app: `postMessage`, validated by the app.
3. Server to project folder: paths resolved inside the project, writes limited by ADR-0003.
4. Server to provider APIs: outbound HTTPS from provider adapters only, with keys read from the environment or the keychain at call time, bounded by the budget.
5. Server to agent process: ACP over the process's standard streams, configured agent only. The agent's own tools and network access stay under the agent's permission system.
6. Preview frame to the internet: not controlled (see the table).
7. CLI to server at launch: it creates the token, picks the ports and reads the configuration. No API route changes them.

### Threats

Evidence marked "spike" was observed with Hono 5.0.2 and `@hono/node-server` 2.1.11: requests sent with `node:http` to set `Host` and `Origin`, and browser cases run with Playwright from two loopback origins. Every control gets a test with the server ticket.

| Actor | Action | Asset and impact | Control | Evidence |
| --- | --- | --- | --- | --- |
| Web page in the user's browser | Cross-site request to a command | Paid call, file write, agent start | Checks 2, 3 and 4, no CORS header | Spike: foreign `Origin` 403, no token 401, `text/plain` 415 |
| Web page | DNS rebinding to `127.0.0.1` | The same, plus project data | Check 1, then the token | Spike: foreign `Host` 403 |
| Web page | Load preview files as subresources or in a frame | Unreleased scenes and assets | No CORS header, `Cross-Origin-Resource-Policy: same-site`, `frame-ancestors` limited to the studio origin | Spike: cross-origin read refused by the browser. The two headers were not exercised |
| Device on the same network | Connect to a listener | Everything above | Loopback binding, no `--host` flag | Spike: LAN address refused with the hostname, accepted without |
| Process of another OS user, or sandboxed without access to the user's files | Call the API | Everything above | Per-launch token | Spike: 401 without the token |
| Scene code or its npm dependencies | Call the API from the preview | Paid call, file write, agent start | Preview on its own origin, without the token and without API route | Spike, from another loopback origin: JSON `POST` stopped at the preflight, `no-cors` `text/plain` `POST` answered 403, `GET` response unreadable |
| Scene code | Post forged messages to the app | Wrong frame or error shown, script injection | Messages validated and rendered as text | Test to write |
| Scene code | Send project data to a remote host | Project content | None in the first version: scenes load remote fonts and assets. Accepted gap | Declared gap |
| Text in project files, comments or agent output | Steer the agent or the assistant towards a paid call or an overwrite | Money, files | Treated as data. The server decides from the command policy and requires the single-use confirmation | Test to write |
| Request to the agent bridge | Start another program, or the agent elsewhere | Files, shell | No executable, arguments or working directory in any schema. Configured agent only | Test to write |
| Reader of logs, events or responses | Read provider keys or the token | Keys, token | Keys stay in the server process. Neither keys nor token appear in responses, events, logs or the trace | Test to write |

## Consequences

### Positive

- One definition per operation: the studio, the CLI and the MCP server run the same commands under the same policy.
- A request needs the loopback address, the right `Host`, the studio origin and the token before any command runs.
- A schema change that the app does not follow fails the type check.

### Negative

- Every studio need, reads included, becomes a catalog command, and the catalog file grows (a cost ADR-0002 already names).
- A script injection in the app would hold the token in `sessionStorage` and the whole API. The CSP and text rendering are the controls.
- Loopback only: remote use over SSH or a dev container works only with a forwarded port of the same number, because of check 1.
- The app handles reconnection of the event stream itself, which `EventSource` would do for free.
- We maintain the typed client instead of using `hc`.
- A process of the same OS user and the outbound network of scene code are not controlled.

### Follow-up

- MDS-29 gives each catalog entry what route generation needs: name, input and output schemas, cost and confirmation policy, read or write.
- The server, agent bridge and render worker tickets hit the risk gate.
- The tests of the threat table come with the server ticket and use fake providers.
- A dependency-cruiser rule lets `src/studio/app/` import `src/catalog/` with type-only imports only.
- Consider a `connect-src` allowlist for the preview once the first example projects show which remote hosts scenes need.

## Links

- [Hono CSRF protection](https://hono.dev/docs/middleware/builtin/csrf)
- [Hono streaming helper](https://hono.dev/docs/helpers/streaming)
- [Workflow, risk gate](../development/workflow.md#risk-gate)
- [Glossary](../product/glossary.md)
