# ADR-0007: Expose commands to the studio through a loopback API with a per-launch token

Date: 2026-12-12

## Status

Accepted (Nathan Delenclos, autonomous V1 session delegated to the coordinator agent, 2026-12-12)

Amended by [ADR-0014](0014-print-the-protected-studio-start-file-link.md) for terminal output.

## Context and problem

The studio app ([ADR-0006](0006-host-the-studio-in-a-custom-spa-with-a-preview-compiled-by-rspack.md)) runs in the user's browser and needs project data, renders and agent sessions. The server that answers it runs on the user's machine with the user's rights: it writes project files, starts paid provider calls, renders, and starts the user's coding agent. Any web page open in the same browser, any device on the same network and the scene code of the preview can try to reach it.

Observed state:

- [ADR-0002](0002-organize-code-in-bounded-contexts-with-clean-layers.md) puts Hono routes generated from the catalog in `src/studio/server/`. `docs/development/parallel-delivery.md` said the web client uses the typed Hono RPC client, whose types come only from chained route definitions. Both cannot hold.
- [ADR-0003](0003-store-projects-as-json-data-and-tsx-scenes.md) limits what the studio writes to script text, comments and render settings.
- The [vision](../product/vision.md#security-rules) keeps provider keys out of files, logs and responses, and lets the agent bridge start only the configured agent.
- The maintainer decided on MDS-14 (2026-12-12): a per-launch token from the first version, loopback only without a `--host` flag, and client types derived from the catalog's Zod schemas.
- ADR-0008 (provider ports, keys and paid calls, MDS-22) and ADR-0009 (command catalog, MDS-29) are proposed in parallel pull requests. This ADR applies their rules to the studio and restates none of them.

Out of scope: the command contract and its dispatch (ADR-0009), provider ports and spending (ADR-0008), the internals of the agent bridge, any hosted or multi-user mode, and a process that already runs as the same OS user with access to the user's files, which can read the project and run the CLI without this API.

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
- the preview listener, on another port and so another origin, serves preview files read-only. It has no API route and never sees the token.

`@hono/node-server` must receive `hostname: '127.0.0.1'`. Without it, the spike's server bound to `::` and answered on the LAN address.

Each listener accepts one `Host` value for the launch, `127.0.0.1:<its port>`. It compares the header on every request, static files included, before it routes the request or reads a file, and answers 403 to any other value. `localhost:<port>` is refused, so the app and the preview have one origin each: the studio origin `http://127.0.0.1:<studio port>` and the preview origin `http://127.0.0.1:<preview port>`.

### Preview files

The preview listener serves two kinds of files and nothing else:

- the output folder of the current preview bundle;
- project assets under roots fixed in code: `assets/`, `library/` and the `audio/` folder of each video (ADR-0003). No request, project file or message adds a root.

Rules:

- **Paths.** The listener resolves the real path of the requested file, symbolic links included, and refuses a path that leaves the allowed roots. It lists no folder. Everything else in the project, `.mds/`, `.git/`, `node_modules/`, dotfiles and source files included, answers 404.
- **Read capability.** Every preview file is private to the launch. The CLI creates a read capability at launch, 32 random bytes, separate from the API token. It is the first path segment of every preview URL, because a frame and its subresources cannot send a header. The listener compares it in constant time and answers 404 without it. It grants reading preview files and nothing on the studio listener. Scene code can read it from its own address, which gives it no file it could not already load. The app gets the preview URL from an authenticated API response.
- **Headers.** Preview responses carry `Cache-Control: no-store`, `Referrer-Policy: no-referrer` so the capability stays out of `Referer`, and the headers of [Frame and messages](#frame-and-messages) and [Network egress of the preview](#network-egress-of-the-preview).

### API

| Route | Purpose |
| --- | --- |
| `POST /api/commands/<name>` | Runs one command of the studio allowlist through the catalog dispatcher of ADR-0009. The JSON body is the command input and nothing else, validated with the command's Zod schema |
| `GET /api/commands` | Lists the commands of the same allowlist with their JSON Schemas (`z.toJSONSchema`) |
| `GET /api/events` | One server-sent event stream: file changes, job progress, agent session updates |

- `GET` never changes state.
- **Allowlist.** One studio allowlist of command names, fixed in code, generates both the routes and the list (ADR-0009). A command outside it, `init` or a `keys` command for example, has no route, is not listed and answers `unknown-command`. No request, project file or message changes the allowlist.
- **Forms.** In the first version the app has hand-written forms for the commands it exposes. Generating forms from the listed schemas is deferred.
- **Files.** There is no generic read or write endpoint. The app reads project data through commands and writes only what ADR-0003 allows. A command resolves paths, symbolic links included, and refuses any path outside the project folder. Writes are atomic and carry the hash of the version they edited; the server refuses a stale write, which covers an agent editing the same file.
- **Render.** A command starts a render and returns a job id. Progress arrives on the event stream. Cancel is a command.
- **Agent bridge.** Commands start, message and cancel an agent session. No request carries an executable, arguments or a working directory. The server starts only the configured agent through its ACP adapter in the project folder. The choice of agent comes from the user's configuration outside the project folder, never from a project file, and no command changes it. The agent process gets an environment without the provider key variables of the ADR-0008 registry, except those the user's configuration names as the agent's own credentials. The agent's permission requests go to the user in the studio. After a cancel with an uncertain result, the server starts nothing again by itself.
- **Dispatch and approval.** The route hands the request to the catalog dispatcher and adds no policy of its own. ADR-0009 applies before any effect. A render and the start of an agent session execute code and need no approval per invocation: the studio allowlist controls their exposure, and MCP, agent sessions and the assistant get them only when the user grants them in their allowlist. In the studio a person confirms an overwrite and a paid call with a cost above zero, with those exact effects, and replacing paid audio always needs that person. Without that confirmation the command answers `confirmation-required` with a safe summary of the effects, which the app shows. An unattended caller follows ADR-0009: `expectedRevision` for an overwrite, and a spending grant, `maxCost` and a project budget for a paid call.
- **Approval transport.** The approval travels in a request header. The server never reads it from the JSON body, the URL or an event, so no command input can carry or forge it. ADR-0009 defines what an approval binds (session, project, command, normalized input, target revisions, accepted ceiling), that it is consumed once and that it is checked again where the effect happens. Text in project files, comments, agent output, model output and preview messages never grants it.
- **Spending.** ADR-0008 applies to every paid command. The app asks for an estimate with `estimateOnly` and shows it, and the ceiling the person accepts becomes the command's `maxCost`. Before each paid adapter call, `spending` checks the ceiling and the budget and issues a permit. A refusal sends no request to the provider and returns the estimate and the remaining budget. Assistant turns are checked against the budget and written to the ledger without a question per turn. A command the assistant proposes goes through the same dispatcher under the session's allowlist. The approval of an overwrite or a paid call, and its ceiling, come from the person, never from the model.
- **Client types.** The client module of `src/studio/app/` takes its types from the catalog's Zod schemas through type-only imports, which the build erases, so rule 4 of ADR-0002 holds.
- **Trace.** The server records each accepted or refused command (time, entry point, invocation identity, command, decision, outcome) in `.mds/`, without inputs, keys or the token.

### Access checks

On every API request, in this order. A check that fails or cannot run refuses the request, and the server starts no other service to recover.

1. The `Host` header is `127.0.0.1:<studio port>`, the value of this launch. The same check runs on the SPA's static files and, with its own port, on the preview listener (see [Listeners](#listeners)).
2. An `Origin` header, when present, is the studio origin. This applies to every method and content type.
3. `Authorization: Bearer <token>` matches the token of this launch: 32 random bytes, compared in constant time.
4. A `POST` body is `application/json`.

Neither listener sends a CORS header. Hono's `csrf()` does not replace check 2: it validates form content types only, and in the spike it let a cross-site JSON `POST` through.

The CLI does not pass the token as a process argument, which other users of the machine can read. It opens the browser on a start file in the user's temporary folder, outside the project, readable by its owner only (0600), which redirects to the studio URL with the token in the fragment. The server deletes that file after the first authenticated request. The CLI prints the URL with the token only when standard output is a terminal. The app keeps it in `sessionStorage`, removes it from the address bar and sends it in the header. The token is never a cookie: cookies are scoped by host and not by port, so the preview origin could send it. The app reads the event stream with `fetch`, because `EventSource` cannot send the header.

### Frame and messages

The app renders script text, comments, agent output and frame messages as text, never as HTML.

| Response | Header |
| --- | --- |
| SPA documents | `Content-Security-Policy` with `frame-ancestors 'none'`, scripts and connections from the studio origin only, and `frame-src` limited to the preview origin |
| Preview HTML | `Content-Security-Policy` with `frame-ancestors http://127.0.0.1:<studio port>`, the exact studio origin, and the directives of [Network egress of the preview](#network-egress-of-the-preview) |
| Preview subresources | `Cross-Origin-Resource-Policy: same-origin` |

The app embeds the preview in an `<iframe>` whose `sandbox` attribute allows scripts and its own origin, and neither popups nor top navigation.

Messages between the app and the preview frame (ADR-0006):

- Each sender passes an exact `targetOrigin`, never `*`. The app posts to the preview origin. The preview posts to the studio origin, which the server writes into the preview page it serves.
- Each receiver drops a message unless `event.origin` is the expected origin, `event.source` is the expected window (the frame's `contentWindow` for the app, `window.parent` for the preview) and the data matches the message schema.
- A preview message changes only what the app displays: ready, current frame, error. It never runs a command, never counts as an approval or a cost ceiling and never reaches the API client. Scene code can post anything, so the app treats every preview message as untrusted data.

### Network egress of the preview

The first version of the preview loads bundled assets only: files of the preview bundle and of the allowed asset roots, all from the preview origin. The Content Security Policy of the preview page sets `default-src 'none'` and allows scripts, styles, images, fonts, media, workers and connections from the preview origin only, with `data:` and `blob:` where the Player needs them. The exact directives come with the preview ticket. The spike did not exercise them. A scene that needs a remote font or asset gets a local copy under `assets/`.

Loading remote assets in the preview needs the maintainer's explicit approval and an update of the upload rule in the [vision](../product/vision.md#security-rules) ("Nothing is uploaded except the text sent to the chosen provider"), because any remote request can carry project content.

Two controls keep the frame from leaving through a navigation, and the preview ticket proves both with a test. The app's `frame-src` limits the frame to the preview origin, and the `sandbox` attribute refuses popups and top navigation. Content Security Policy does not cover WebRTC, so a scene that opens a peer connection is a declared gap.

### Flows and trust boundaries

A bounded context or a module is not a trust boundary. These passages are, each with what authenticates or validates it:

1. Studio app to studio listener: the four access checks, then the studio allowlist, the command's Zod schema and the approval and spending checks of ADR-0009 and ADR-0008.
2. Preview frame to preview listener: the `Host` check and the read capability, then read-only files under the allowed roots. Preview frame to studio app: `postMessage`, checked on origin, source and schema, for display only.
3. Server to project folder: paths resolved inside the project, writes limited by ADR-0003.
4. Server to provider APIs: outbound HTTPS from provider adapters only, with keys read from the environment or the keychain at call time, bounded by the budget.
5. Server to agent process: ACP over the process's standard streams, configured agent only. The agent's own tools and network access stay under the agent's permission system.
6. Preview frame to the internet: closed in the first version, WebRTC excepted (see [Network egress of the preview](#network-egress-of-the-preview)).
7. CLI to server at launch: it creates the token, picks the ports and reads the configuration. No API route changes them.
8. Render browser to the internet: not closed yet. Scene code in a render can send project content to a remote host until the render ticket blocks it (see [Follow-up](#follow-up)).

### Threats

Evidence marked "spike" was observed with Hono 5.0.2 and `@hono/node-server` 2.1.11: requests sent with `node:http` to set `Host` and `Origin`, and browser cases run with Playwright from two loopback origins. Every control gets a test with the server ticket.

| Actor | Action | Asset and impact | Control | Evidence |
| --- | --- | --- | --- | --- |
| Web page in the user's browser | Cross-site request to a command | Paid call, file write, agent start | Checks 2, 3 and 4, no CORS header | Spike: foreign `Origin` 403, no token 401, `text/plain` 415 |
| Web page | DNS rebinding to `127.0.0.1` | The same, plus project data and preview files | `Host` check on both listeners before routing, then the token or the read capability | Spike: foreign `Host` 403 on the API. Preview listener and static files: test to write |
| Web page | Load preview files as subresources or in a frame | Unreleased scenes and assets | No CORS header, read capability in the URL, `Cross-Origin-Resource-Policy: same-origin`, `frame-ancestors` limited to the exact studio origin | Spike: cross-origin read refused by the browser. The headers and the capability were not exercised |
| Web page | Frame the studio app to capture a click | Paid call, overwrite, render or agent start | `frame-ancestors 'none'` on the SPA | Test to write |
| Web page or scene code | Request a preview path, or a symbolic link, that leads outside the bundle and the asset roots | Project files, user files | Allowed roots fixed in code, real path resolved, no folder listing | Test to write |
| Device on the same network | Connect to a listener | Everything above | Loopback binding, no `--host` flag | Spike: LAN address refused with the hostname, accepted without |
| Process of another OS user, or sandboxed without access to the user's files | Call the API or read preview files | Everything above | Per-launch token for the API, per-launch read capability for preview files | Spike: 401 without the token. Capability and start file: test to write |
| Caller that holds the token | Run a command the studio does not expose, or put an approval in the command input | Paid call, overwrite, code execution | Routes and list generated from one allowlist. Approval read from a header only and bound by ADR-0009 | Test to write |
| Scene code or its npm dependencies | Call the API from the preview | Paid call, file write, agent start | Preview on its own origin, without the token and without API route | Spike, from another loopback origin: JSON `POST` stopped at the preflight, `no-cors` `text/plain` `POST` answered 403, `GET` response unreadable |
| Scene code | Post forged messages to the app | Wrong frame or error shown, script injection, a forged approval | Exact `targetOrigin`, checks on `event.origin`, `event.source` and the schema, text rendering. Preview messages are display only | Test to write |
| Scene code | Send project data to a remote host | Project content | Bundled assets only: preview Content Security Policy limited to the preview origin, the app's `frame-src`, frame `sandbox`. Remote assets need the maintainer's approval and a vision update. WebRTC is a declared gap | Test to write |
| Scene code in a render | Send project data to a remote host | Project content | Declared gap: `render` stays off the studio allowlist until the render ticket blocks these requests or the maintainer accepts the gap | Test to write |
| Text in project files, comments or agent output | Steer the agent or the assistant towards a paid call or an overwrite | Money, files | Treated as data. A paid call needs the person's approval, or a spending grant for an unattended caller, plus `maxCost` and a budget (ADR-0009, ADR-0008). An overwrite needs the person's confirmation, or `expectedRevision` for an unattended caller, which only stops stale writes. Replacing paid audio needs a person | Test to write |
| Request to the agent bridge | Start another program, or the agent elsewhere | Files, shell | No executable, arguments or working directory in any schema. Configured agent only | Test to write |
| Reader of logs, events or responses | Read provider keys or the token | Keys, token | Keys are read in the server process and kept out of the agent's environment, except the agent's own credentials. A shell run as the same user can still reach them, which ADR-0008 declares. Neither keys nor token appear in responses, events, logs or the trace | Test to write |

## Consequences

### Positive

- One definition per operation: the studio, the CLI and the MCP server run the same commands under the same policy.
- A request needs the loopback address, the right `Host`, the studio origin and the token before any command runs.
- A preview file needs the loopback address, the `Host` of the launch and the read capability, and scene code reaches no remote host through a fetch.
- A schema change that the app does not follow fails the type check.

### Negative

- Every studio need, reads included, becomes a catalog command, and the catalog file grows (a cost ADR-0002 already names).
- A script injection in the app would hold the token in `sessionStorage` and the whole API, renders and agent sessions included, with no prompt. The CSP and text rendering are the controls.
- Loopback only: remote use over SSH or a dev container works only with both ports forwarded under the same numbers and opened as `127.0.0.1`, because of check 1.
- Scenes cannot load remote fonts or assets in the first version. Fonts from a CDN, `@remotion/google-fonts` included, need a local copy.
- A render and an agent session start run without a per-invocation approval: any caller that holds the token can start them, so the token and the studio allowlist are the only gates on code execution.
- The app handles reconnection of the event stream itself, which `EventSource` would do for free.
- We maintain the typed client instead of using `hc`.
- A process of the same OS user is not controlled, and neither is WebRTC from scene code.

### Follow-up

- ADR-0009 gives each catalog entry what route generation needs. The server ticket adds the studio allowlist and the approval header.
- The server, agent bridge and render worker tickets hit the risk gate.
- The tests of the threat table come with the server ticket and use fake providers.
- A dependency-cruiser rule lets `src/studio/app/` import `src/catalog/` with type-only imports only.
- Remote assets in the preview are a new decision: the maintainer's approval, an update of the vision's upload rule and an allowlist of hosts.
- The render ticket blocks network requests from scene code during renders, with the same local-assets rule as the preview, and tests it. Whether Remotion can block every request is not verified. `render` joins the studio allowlist only once that test passes or the maintainer accepts the gap.

## Links

- ADR-0008, provider ports, keys and paid calls ([pull request 8](https://github.com/Nathandelenclos/motion-design-studio/pull/8))
- [ADR-0009](0009-define-commands-once-in-the-catalog.md), command catalog
- [Hono CSRF protection](https://hono.dev/docs/middleware/builtin/csrf)
- [Hono streaming helper](https://hono.dev/docs/helpers/streaming)
- [Workflow, risk gate](../development/workflow.md#risk-gate)
- [Glossary](../product/glossary.md)
