# ADR-0002: Organize code in bounded contexts with clean layers

Date: 2026-12-12

## Status

Accepted (Nathan Delenclos, 2026-12-12)

## Context and problem

One package ([ADR-0001](0001-build-on-node-typescript-and-remotion-in-one-npm-package.md)) holds Node code (CLI, MCP server, studio server, providers) and browser code (scene runtime, studio UI). Four entry points run the same operations: CLI and skills, MCP, the studio agent bridge and the built-in chat. Up to four agents implement tickets in parallel.

Without explicit boundaries, provider SDKs leak into business rules, browser bundles pull Node modules, and parallel tickets collide in shared folders. The project's Grace talents require the dependency rule, ports and adapters, use cases, feature structure, a ubiquitous language and value objects.

## Decision criteria

1. Business rules (theme, script, timing, mixing, budget) are testable without network, file system or Remotion.
2. One operation is defined once and exposed identically by every entry point.
3. Parallel tickets touch disjoint folders.
4. The rules are checked by a machine on every pull request.
5. No more structure than the code needs.

## Considered options

### Layers by technical type (`commands/`, `services/`, `adapters/`, `components/`)

Familiar and short, but every feature spreads over every folder (criterion 3 fails) and nothing stops a service from importing an SDK (criteria 1 and 4 fail).

### Bounded contexts, each with clean layers, behind a command catalog

One folder per business context, each split into `domain`, `application`, `infrastructure` and `interface`. Entry points only see a catalog of commands. More folders up front, but each meets criteria 1 to 4.

### One package per context in a monorepo

Strongest isolation, but contradicts ADR-0001 and adds release work (criterion 5 fails).

## Decision

Bounded contexts with clean layers behind a command catalog.

### Contexts

`shared` (minimal kernel: `FrameRate`, `Duration`, `FrameNumber`, `Cost`, `Result`), `project`, `theme`, `script`, `narration`, `music`, `sound-effects`, `mix`, `staging`, `render`, `review`, `spending`, `agent-bridge`, `assistant`, and `catalog`. A new context needs an ADR update.

### Layers inside a context

```
src/<context>/
├─ domain/            entities, value objects, domain rules; no I/O
├─ application/
│  ├─ ports/          interfaces in business terms, with their contract suites
│  └─ use-cases/      <Verb><Entity>UseCase, one action each
├─ infrastructure/    <Technology><Port> adapters
├─ interface/
│  ├─ commands.ts     catalog entries: Zod input schema, use case, cost and confirmation policy
│  └─ remotion/       hooks for scenes, re-exported by src/runtime
└─ index.ts           the only file other code may import
```

### Entry points

```
src/cli/            Node: parseArgs generated from the catalog
src/mcp/            Node: MCP stdio server generated from the catalog
src/studio/server/  Node: Hono routes generated from the catalog, file watching, progress events
src/studio/app/     browser: React SPA, organized by feature, with design-system/ in atomic levels
src/runtime/        browser: public entry for scene code
```

`src/catalog/compose.ts` is the only place that wires adapters to ports.

### Dependency rules (checked by dependency-cruiser in CI)

1. `domain` imports only its own context's `domain` and `shared`.
2. `application` imports no `infrastructure` and no `interface`.
3. A context imports another context only through its `index.ts`.
4. `runtime` and `studio/app` import no `node:*` module and no `infrastructure`.
5. `cli`, `mcp` and `studio/server` import contexts only through `catalog`.
6. No circular dependencies.

### Naming

Names come from the [glossary](../product/glossary.md). Ports name an intention (`SpeechSynthesizer`), adapters prefix the technology (`ElevenLabsSpeechSynthesizer`), use cases follow `<Verb><Entity>UseCase`. No `Manager`, `Helper`, `Dto` or `Impl` in `domain`.

### Tests

Unit and scenario tests sit next to the code. Each port has a contract suite that every adapter runs against a fake provider. Studio end-to-end tests and approved renders live in `e2e/`.

## Consequences

### Positive

- Domain tests run in milliseconds with no mocks of SDKs.
- Adding an entry point or a provider touches one folder.
- Parallel tickets map to contexts, which matches the wave rule in [parallel delivery](../development/parallel-delivery.md).

### Negative

- More folders and files than a flat layout, even for small contexts.
- The catalog is a central file that many tickets edit; conflicts there are expected and must stay small.
- dependency-cruiser becomes a development dependency and a required check.

### Follow-up

- MDS-41 adds dependency-cruiser, the rules above and the CI job.
- MDS-29 details the catalog format.
- C4 context and container diagrams are added to `docs/architecture/` with the first code.

## Links

- [Glossary](../product/glossary.md)
- [ADR-0003, project files](0003-store-projects-as-json-data-and-tsx-scenes.md)
