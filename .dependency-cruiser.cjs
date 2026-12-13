// The dependency rules of docs/adr/0002, checked from the repository root.

// Folders of src/ that are not bounded contexts.
const NOT_CONTEXTS = 'cli|mcp|runtime|studio|catalog'
const INDEX = '^src/[^/]+/index\\.ts$'
const INFRASTRUCTURE = '^src/.+/infrastructure/'
// Captures the context of the importing file in $1.
const CONTEXT = '^src/([^/]+)/'
// Tests next to domain code may import packages such as vitest. Contract suites live in application/ports.
const TEST_FILE = '\\.(test|spec)\\.ts$'
// Domain may import its own domain and the domain of the shared kernel.
const DOMAIN_TARGETS = '^src/($1|shared)/domain/'

const domainStaysPure = (from, to) => ({
  name: 'domain-stays-pure',
  comment: 'Domain imports only its own domain and the shared kernel; its tests may also import packages.',
  severity: 'error',
  from,
  to,
})

const contextThroughIndex = (from, allowed) => ({
  name: 'context-through-index',
  comment: 'A context imports another context only through its index.ts.',
  severity: 'error',
  from,
  to: { path: '^src/[^/]+/', pathNot: allowed },
})

module.exports = {
  forbidden: [
    domainStaysPure({ path: `${CONTEXT}domain/`, pathNot: TEST_FILE }, { pathNot: DOMAIN_TARGETS }),
    domainStaysPure(
      { path: `${CONTEXT}domain/.*${TEST_FILE}` },
      { path: '^src/', pathNot: DOMAIN_TARGETS },
    ),
    domainStaysPure({ path: `${CONTEXT}domain/.*${TEST_FILE}` }, { dependencyTypes: ['core'] }),
    {
      name: 'application-no-outer-layer',
      comment: 'Application imports no interface; inner-layers-stay-inner covers infrastructure.',
      severity: 'error',
      from: { path: '^src/[^/]+/application/' },
      to: { path: '^src/.+/interface/' },
    },
    // Domain files may import the shared kernel's domain directly; other files use its index.ts.
    contextThroughIndex(
      { path: CONTEXT, pathNot: [`^src/(${NOT_CONTEXTS})/`, '^src/[^/]+/domain/'] },
      [`^src/($1|${NOT_CONTEXTS})/`, INDEX],
    ),
    contextThroughIndex(
      { path: `${CONTEXT}domain/`, pathNot: `^src/(${NOT_CONTEXTS})/` },
      [`^src/($1|${NOT_CONTEXTS})/`, INDEX, DOMAIN_TARGETS],
    ),
    {
      name: 'index-hides-infrastructure',
      comment: 'A context index.ts does not expose adapters; only catalog/compose.ts wires them.',
      severity: 'error',
      from: { path: '^src/([^/]+)/index\\.ts$' },
      to: { path: '^src/$1/infrastructure/' },
    },
    {
      name: 'index-exposes-only-commands',
      comment: 'From its interface layer, a context index.ts exposes only commands.ts and remotion/; ports live in application/ports.',
      severity: 'error',
      from: { path: '^src/([^/]+)/index\\.ts$' },
      to: { path: '^src/$1/interface/', pathNot: '^src/$1/interface/(commands\\.ts$|remotion/)' },
    },
    {
      name: 'context-no-entry-point',
      comment: 'Contexts import no entry point and not the composition root.',
      severity: 'error',
      from: { path: '^src/[^/]+/', pathNot: [`^src/(${NOT_CONTEXTS})/`, '^src/[^/]+/application/'] },
      to: { path: ['^src/(cli|mcp|runtime|studio)/', '^src/catalog/compose\\.ts$'] },
    },
    {
      name: 'inner-layers-stay-inner',
      comment: 'Application reaches no adapter, no interface file other than commands.ts and remotion/, no entry point and no composition root, even through relays. Domain is closed by domain-stays-pure.',
      severity: 'error',
      from: { path: '^src/[^/]+/application/', pathNot: `^src/(${NOT_CONTEXTS})/` },
      to: {
        path: [
          INFRASTRUCTURE,
          '^src/[^/]+/interface/(?!commands\\.ts$|remotion/)',
          '^src/(cli|mcp|runtime|studio)/',
          '^src/catalog/compose\\.ts$',
        ],
        reachable: true,
      },
    },
    {
      name: 'inner-layers-skip-own-index',
      comment: 'Domain and application do not import their own index.ts, which also exposes the interface layer.',
      severity: 'error',
      from: { path: '^src/([^/]+)/(domain|application)/', pathNot: `^src/(${NOT_CONTEXTS})/` },
      to: { path: '^src/$1/index\\.ts$' },
    },
    contextThroughIndex(
      { path: '^src/catalog/', pathNot: '^src/catalog/compose\\.ts$' },
      [`^src/(${NOT_CONTEXTS})/`, INDEX],
    ),
    contextThroughIndex({ path: '^src/catalog/compose\\.ts$' }, [`^src/(${NOT_CONTEXTS})/`, INDEX, INFRASTRUCTURE]),
    {
      name: 'browser-no-node-core',
      comment: 'runtime, studio/app and studio/preview run in the browser.',
      severity: 'error',
      from: { path: '^src/(runtime|studio/(app|preview))/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'browser-no-infrastructure',
      comment: 'runtime, studio/app and studio/preview import no adapter.',
      severity: 'error',
      from: { path: '^src/(runtime|studio/(app|preview))/' },
      to: { path: INFRASTRUCTURE },
    },
    {
      name: 'studio-browser-types-only-from-catalog',
      comment: 'The Studio app and preview only import catalog or runtime types.',
      severity: 'error',
      from: { path: '^src/studio/(app|preview)/' },
      to: { path: '^src/(catalog|runtime)/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'studio-entry-points-are-independent',
      comment: 'The Studio app, preview and server share contracts without importing one another.',
      severity: 'error',
      from: { path: '^src/studio/(app|preview|server)/' },
      to: { path: '^src/studio/(app|preview|server)/', pathNot: '^src/studio/$1/' },
    },
    {
      name: 'runtime-no-node-entry-points',
      comment: 'The browser runtime may import only types from Node entry points and context application code or index files.',
      severity: 'error',
      from: { path: '^src/runtime/' },
      to: {
        path: [
          '^src/(catalog|cli|mcp|studio/server)/',
          `^src/(?!(?:${NOT_CONTEXTS})/)[^/]+/(application/|index\\.ts$)`,
        ],
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'entry-point-through-catalog',
      comment: 'cli, mcp and studio/server reach contexts only through the catalog.',
      severity: 'error',
      from: { path: '^src/(cli|mcp|studio/server)/' },
      to: { path: '^src/[^/]+/', pathNot: `^src/(${NOT_CONTEXTS})/` },
    },
    {
      name: 'no-circular',
      comment: 'No circular dependencies.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'interface-through-application',
      comment: 'Interface goes through application, not straight to domain or infrastructure.',
      severity: 'warn',
      from: { path: `${CONTEXT}interface/` },
      to: { path: '^src/$1/(domain|infrastructure)/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    // Also check type-only imports.
    tsPreCompilationDeps: true,
    enhancedResolveOptions: { extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json'] },
  },
}
