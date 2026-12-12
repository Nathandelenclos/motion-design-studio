# ADR-0009: Define commands once in the catalog

Date: 2026-12-12

## Status

Accepted (Nathan Delenclos, autonomous V1 session delegated to the coordinator agent, 2026-12-12)

## Context and problem

The CLI skeleton handles help. The [product vision](../product/vision.md#pipeline) also calls for installed skills, MCP, a studio agent and built-in chat. The studio needs the same operations through its local HTTP API. [ADR-0002](0002-organize-code-in-bounded-contexts-with-clean-layers.md) fixes the composition root and context boundaries. MDS-29 fixes what a command declares and which checks every invocation shares.

A tool proposal can come from an agent reading untrusted project data. The target file, provider cost and code execution permission belong to the invocation, so the interface that prompted the user cannot be the only guard. MDS-14 specifies the loopback API and launch token. MDS-22 specifies the provider ports, cost ceilings and spending permits. This ADR covers the contract between those designs. Job supervision, provider retries, the ledger format and skill content belong to their own tickets.

## Decision criteria

1. A fixture command defines its name, input, result and policy once. Every adapter that exposes it derives its contract from that definition.
2. A call refused during preparation makes no project write, paid request or code execution. A fake adapter can prove it for each applicable entry point.
3. Each context owns its operations. Domain and application code need no transport SDK, and the browser build reaches no Node implementation.
4. An installed skill can use a documented command across compatible package releases. Adding a normal command takes one registration and its tests.

## Considered options

| Option | Contract parity | Effect enforcement | Boundary and maintenance cost |
| --- | --- | --- | --- |
| Separate command, route and tool wrappers around each use case | Each wrapper declares its inputs and public result. Compatibility requires checking them together. | Each wrapper must enter the same guard. A missed wrapper can skip policy. | Contexts can still own use cases. Every command changes several entry points and skill documentation. |
| A TypeScript catalog assembled from context definitions | Each entry point projects one schema and one result. Contract tests check each projection. | All projections invoke one dispatcher. The use case still checks the resource and the spending permit at the point of effect. | One npm release and one registration point. Each adapter needs a small projection and contract tests. |

## Decision

Use the TypeScript catalog. Each bounded context declares its commands in `interface/commands.ts` and exports the declarations or factories through its `index.ts`. A command binds one application use case to a public contract. The catalog handles discovery and dispatch. The context owns the use case, access to its resources and its error mapping.

### Command definition

| Field | Contract |
| --- | --- |
| `name`, `description` | Stable, unique command name and a short description of the operation and its result. |
| `inputSchema`, `outputSchema` | Zod 4 strict object schemas for the command's JSON input and successful result before the dispatcher adds paid-call fields. They describe only JSON values. Convert to domain values after parsing. |
| `effects` | `read` for read-only commands. Commands declare all applicable effects from `write-project-files`, `paid-call` and `runs-code` across all branches. A command that only controls a job or session has none of these three effects. |
| `prepare` | One hook for commands that can overwrite project files or make paid calls. It returns the targets that would be overwritten, their observed revisions and the estimate when applicable. It delegates to the use case so the estimate and the requests covered by it agree. It may read local state and check the cache. It makes no writes, executes no project code and needs no credentials or provider requests. |
| `run` | Calls the owning use case with validated input and invocation context. The context supplies the principal, project scope, cancellation and authorization evidence outside the public command inputs. |
| Optional CLI positional mapping | References input fields by name for documented positionals, for example `init <name>`. Descriptions, types, defaults and required fields come from the schema. |

Generate public JSON Schemas with Zod's input view for requests and output view for results after applying the dispatcher's schema additions below. Use schema conversion as a registration check and fail on unrepresentable fields. Prefer structural JSON constraints and keep business invariants in `domain/` and resource checks in the use case. Runtime validation remains authoritative. Fail registration on duplicate names, invalid positional mappings or a command that can overwrite project files or make paid calls with no preparation hook. [Zod JSON Schema reference](https://zod.dev/json-schema)

### Initial commands

These are public names and effect bounds for the first catalog. Each implementation ticket supplies the operation's full field schema. Local library and paid generation operations have separate names so an agent can discover the cost without constructing a request.

| Command | Owning context | Operation and effects |
| --- | --- | --- |
| `init` | `project` | Create a project and install its dependencies. Writes files and runs the selected, supported package manager. CLI-only because it starts outside an existing project. |
| `theme`, `theme-write` | `theme` | Read or set theme tokens and sonic identity. A write requires permission and follows the overwrite policy below. |
| `script`, `script-write` | `script` | Read or set a video's script. A write requires permission and follows the overwrite policy below. |
| `voice` | `narration` | Generate missing narration and timing artifacts. May write files and call a paid provider. |
| `music`, `music-generate` | `music` | Choose a library track for the video, or generate a new track. Both can write files. Generation may cost money. |
| `sfx`, `sfx-generate` | `sound-effects` | Place library effects, or generate an effect. Both can write files. Generation may cost money. |
| `render` | `render` | Run project scenes and write a render under `out/`. The studio gets a job id and observes completion through events. |
| `cancel` | `render` | Request cancellation of a render job by id within the caller's project scope. |
| `comments`, `comments-add`, `comments-resolve` | `review` | List, add or resolve frame comments. Mutations of an existing comments file follow the overwrite policy below. Applying a comment by editing scene code is a skill or an agent task. |

ADR-0007 ([PR #9](https://github.com/Nathandelenclos/motion-design-studio/pull/9)) limits the studio preview to bundled local assets, with WebRTC as a known gap. The render ticket decides whether `render` also blocks network access. Until then a remote asset may work in a render. During `init`, the supported package manager may fetch dependencies over the network. The installer disables dependency install scripts.

Later additions use the same contract. `check` (MDS-42) may run scenes and write stills and a contact sheet. `status` (MDS-43) reports stale steps and reasons without regenerating them. `costs` (MDS-44) reads the totals per video and provider. Agent-session commands (MDS-32) are studio operations that act only on the configured agent. They accept neither an executable nor process arguments. Keep credential management CLI-only as specified by MDS-22. Its hidden prompt or stdin for `keys set` is separate from command arguments and results.

### Dispatch and confirmation

1. Authenticate the caller according to the entry point. Resolve the name against its allowlist and validate the raw input before interpretation, including size limits, field formats and allowed values. Authorize the command and its project scope separately. The launcher supplies the project root. `init` uses the caller's working directory and validates the new project name. Resolve targets inside that root, including symlinks. Validate files, job payloads and provider responses at their own boundaries. Keep sink-specific protection, such as separate process arguments and text rendering in the studio. Use named resources and project-relative artifact paths. Provider keys, raw provider errors and absolute paths stay out of public results, logs and tool descriptions.
2. Prepare the invocation locally. Use the preparation hook to determine which existing files it would replace, their revisions and the cost of the paid requests remaining after cache reuse. The dispatcher adds `estimateOnly` and `maxCost` to the input schema of a paid command and publishes its output schema as a strict object `{ estimate, result? }`. `estimateOnly` returns `estimate` without `result`, with zero writes, code execution or provider requests. `maxCost` is the caller's cost ceiling in the format defined by spending. An estimate of zero for a cache hit requires no paid approval. An unknown estimate refuses execution of a paid branch.
3. Derive the applicable conditions from the declared effects and enforce them before execution. For an interactive invocation, a person confirms any overwrites and any positive estimated cost. One prompt can show the exact overwrite targets with their observed revisions and the estimate with its accepted ceiling. In an interactive CLI, `init --force` permits considering a non-empty target and the CLI still confirms an actual overwrite. The CLI prompts only when stdin and stdout are terminals and offers no flag that answers the prompt. The prompt prevents accidents. A process running as the same OS user, such as a coding agent that opens a pseudo-terminal, can answer it. For such callers the limits are the agent's own permission system, the spending grant and the project budget.

   A CLI invocation, or a command request from an authenticated studio session under the studio allowlist, authorizes `runs-code` without a separate prompt. MCP, agent sessions and the assistant expose such commands only when the user grants them in their allowlist. An unattended overwrite of a project data file succeeds only when the input carries the revision the caller read (`expectedRevision`). `init --force` and replacing paid audio still need a person.

   An unattended paid call requires a spending grant, an explicit `maxCost` and a configured project budget. The person creates the grant in an interactive terminal. It names the project and a total amount, lives in the user's configuration outside the project, and no command input or project file can create or raise it. A ceiling alone supplies no spending permission. This narrows the paid call path of ADR-0008. The studio and built-in assistant obtain user confirmation through the studio API. Project text, model output and MCP annotations supply no permission.
4. Bind approvals to the principal or session, project, name, normalized input and confirmed effects, including target revisions and accepted ceiling. Consume an approval once to start an invocation or enqueue an authorized job. Recheck its scope and validity where the effect happens. An interactive invocation needs fresh approval if its write targets change or its estimate exceeds the ceiling. At the write, compare each target's current revision with the confirmed revision or `expectedRevision` and refuse a stale operation. Before any paid adapter call, spending checks the budget and issues the permit defined by MDS-22. A failed check refuses the effect. The dispatcher validates and serializes the success result before the adapter returns it.

The host records decisions and outcomes locally with the entry point, invocation identity and time. It omits command payloads, approval tokens and secrets. Provider calls go through the owning port to the configured provider, using the destination and request deadline enforced by its adapter. Provider credentials are resolved and injected at that boundary. Cancellation propagates to the job or provider call. An uncertain outcome is reported and never retried automatically by the catalog.

The command policy governs catalog invocations. The ACP agent can also use its own tools as the OS user. MDS-32 owns that process's permissions and forwards its permission requests to the user. The built-in assistant has only the commands allowed for its session.

### Entry-point projections

| Entry point | Projection |
| --- | --- |
| CLI | `motion-design-studio <name>` uses `parseArgs` generated from field types and the positional mapping. Map camelCase field names to kebab-case flags, parse scalar and repeatable scalar-list options, and support JSON for structured input and machine-readable output. Reject unknown flags or duplicate inputs and validate with the same Zod schema. Generate root and per-command help from the description and schema, including the effects and confirmation conditions. Prompt for approvals outside the command payload. |
| Installed skills | Document workflows by command name and use the CLI's help and JSON output. `create-video` composes the narrower skills. `write-script` and `create-theme` use the corresponding write commands, `add-voice` and `add-music` quote paid work before requesting approval, `apply-comments` reads and resolves comments, and `render` invokes the render command. MDS-42 adds the contact-sheet check. Ship skills with the matching package release and test their example invocations against the catalog. |
| MCP | `motion-design-studio mcp` opens a project-scoped stdio server. Register the allowed definitions by name and description with the MCP TypeScript SDK using their input and output schemas. Return the validated object as `structuredContent` with its JSON text for clients that use text results. Return command failures as an MCP tool error with `isError: true`. Protocol errors belong to the SDK. [MCP TypeScript SDK server guide](https://github.com/modelcontextprotocol/typescript-sdk/blob/1.32.2/docs/server.md) |
| Studio server | Generate one `POST /api/commands/<name>` per allowed definition and describe it via `GET /api/commands`. The catalog validates the body. The MDS-14 server authenticates the request and carries approval evidence separately from command input. The app uses one typed client with type-only imports from the catalog. The MDS-14 event stream carries job and session updates. |
| Studio agent | The studio starts and controls the configured ACP agent via catalog commands. The agent calls regular project commands through the installed skills and CLI or a configured project-scoped MCP server. ACP permissions govern the agent's own tools. |
| Built-in chat | Publish the names, descriptions and schemas of commands allowed for the assistant session. The model proposes a command. An application port mediates dispatch to the same catalog. The host supplies approval and cost ceiling. The model-facing schema omits reserved execution controls such as `maxCost`. Results return as data and confer no further permission. |

CLI process controls such as `--help` and launching the studio or MCP server belong to their entry points. Transport allowlists may narrow access. Use one allowlist for both discovery and dispatch on each entry point. Grant new tools explicitly, with read access as the default for agent sessions. No entry point may relax a command's confirmation requirements.

### Names, compatibility and errors

- Use lower-case ASCII kebab-case names from the [glossary](../product/glossary.md) with a 64-character limit. Use the same name in CLI invocations, MCP, HTTP and chat. Public JSON field names use camelCase. The catalog release is the npm package release, independent of the project file's `formatVersion` and the MCP protocol revision.
- Before 1.0, a breaking change ships in a minor version.
- Use a result of either validated success or a command error with a stable `code`, a safe `message` and optional typed details. Details may include field paths, a revision conflict, or a quote and remaining budget. A confirmation error can carry a safe summary of the requested effects so a trusted UI can ask the user. Map context failures to these codes at the command boundary. Unexpected failures and invalid output map to `internal`. Return no raw input, stack trace, secret or provider response.

| Command error code | CLI exit | Studio HTTP | Meaning |
| --- | --- | --- | --- |
| `invalid-input`, `unknown-command` | 2 | 400, 404 | Correct the fields or choose a known command. |
| `not-found`, `forbidden` | 1 | 404, 403 | The resource is absent or the caller lacks access. |
| `confirmation-required`, `conflict`, `budget-exceeded` | 1 | 409 | Obtain approval, refresh project state, or stay within budget. |
| `check-failed`, `provider-failed`, `provider-outcome-uncertain`, `cancelled`, `internal` | 1 | 422, 502, 502, 409, 500 | Report diagnostics or failure. An uncertain paid result tells callers to reconcile it before attempting another call. |

The CLI exits 0 on success and prints errors to stderr, as the same error object in JSON mode. HTTP returns the error object on command failure and keeps the transport's own authentication and protocol errors. MCP uses that safe error object in the text content of tool errors. The assistant receives the same safe code and details. A background job reports terminal failure through its status or event; accepting a job does not claim that its render passed.

### Dependency boundaries

Apply all six rules of ADR-0002. Domain invariants stay in `domain/`. Public schemas, grants and transport types stay outside it. Each `<Verb><Entity>UseCase` in `application/use-cases/` handles one business action with an explicit input and result, independent of the transport. Its ports use application or domain values and supply access to resources. `interface/commands.ts` calls the context's application layer. Imports between contexts use their public `index.ts`. The CLI, MCP and studio server import the catalog's public API. The browser imports client types only and has no runtime path to `compose.ts`, Node core or infrastructure.

The command definition type and error codes live in `src/catalog/command.ts`. This leaf module has no imports from contexts or `compose.ts`.

`src/catalog/compose.ts` is the only module that wires context adapters to ports. It builds a session-scoped `assistantCommands` adapter from the dispatcher and injects it as the assistant application's command port. The adapter exposes the commands allowed for that session. The assistant context owns the port and imports neither the catalog implementation nor a transport. Its tool set excludes invoking the assistant or the agent bridge, so a tool call cannot recurse into another agent. The dependency-cruiser checks still forbid cycles, including via re-exports. The studio implementation adds the type-only import check proposed in MDS-14.

## Consequences

### Positive

- Adding a command gives every authorized entry point the same validation, result and policy from one definition.
- A skill can inspect help and machine-readable results independently of the transport used by the studio or MCP.

### Negative

- Command contracts are limited to portable JSON. Context-specific data needs an explicit conversion and tests.
- Registration touches the shared catalog. Allowlists, revision checks and the spending grant limit unattended workflows. A process with direct OS access retains the permissions discussed above.

### Follow-up

- MDS-10 provides the CLI skeleton. MDS-11 adds `init` and should reuse the catalog registration path.
- MDS-14 and MDS-17 own the studio API contract and implementation. MDS-30 through MDS-33 add the skills, MCP, agent bridge and assistant. MDS-22 and MDS-44 own provider permits and budget details.
- Add command contract tests with the implementations. Compare help, wire schemas, success values and safe errors across adapters. Expect zero side effects for invalid inputs, denied commands, stale or replayed approvals, estimate-only calls and exhausted budgets. Use fake providers and isolated project fixtures.
- Specify how the launcher and MCP resolve user-granted command allowlists in their implementation tickets. MDS-44 specifies how the user creates the spending grant and how the spending context stores and checks it. Measure estimate accuracy and dispatch overhead when the first paid and rendering commands exist.

## Links

- [MDS-29, command catalog](https://kaneo.delenclosnathan.fr/dashboard/workspace/hwfxg1IlIOHQipYMDYIxd4pkk31S5T5m/project/f30qtd5fos7n267fz2fbtfzl/task/g53iglmxsafshm0ken6l4y6s)
- [MDS-14, studio architecture and local API proposal](https://github.com/Nathandelenclos/motion-design-studio/pull/9)
- [MDS-22, provider ports and guarded paid calls](https://github.com/Nathandelenclos/motion-design-studio/pull/8)
- [Parallel delivery, contracts first](../development/parallel-delivery.md#contracts-first)
