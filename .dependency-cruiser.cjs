// The dependency rules of docs/adr/0002, checked from the repository root.

// Folders of src/ that are not bounded contexts.
const NOT_CONTEXTS = 'cli|mcp|runtime|studio|catalog'
const INDEX = '^src/[^/]+/index\\.ts$'
const INFRASTRUCTURE = '^src/.+/infrastructure/'
// Captures the context of the importing file in $1.
const CONTEXT = '^src/([^/]+)/'
// Tests and contract suites next to domain code may import packages such as vitest.
const TEST_FILE = '\\.(test|spec|contract)\\.ts$'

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
    domainStaysPure({ path: `${CONTEXT}domain/`, pathNot: TEST_FILE }, { pathNot: '^src/($1/domain|shared)/' }),
    domainStaysPure(
      { path: `${CONTEXT}domain/.*${TEST_FILE}` },
      { path: '^src/', pathNot: '^src/($1/domain|shared)/' },
    ),
    domainStaysPure({ path: `${CONTEXT}domain/.*${TEST_FILE}` }, { dependencyTypes: ['core'] }),
    {
      name: 'application-no-outer-layer',
      comment: 'Application imports no infrastructure nor interface.',
      severity: 'error',
      from: { path: '^src/[^/]+/application/' },
      to: { path: '^src/.+/(infrastructure|interface)/' },
    },
    // Domain files may import any file of the shared kernel; other files use its index.ts.
    contextThroughIndex(
      { path: CONTEXT, pathNot: [`^src/(${NOT_CONTEXTS})/`, '^src/[^/]+/domain/'] },
      [`^src/($1|${NOT_CONTEXTS})/`, INDEX],
    ),
    contextThroughIndex(
      { path: `${CONTEXT}domain/`, pathNot: `^src/(${NOT_CONTEXTS})/` },
      [`^src/($1|shared|${NOT_CONTEXTS})/`, INDEX],
    ),
    contextThroughIndex(
      { path: '^src/catalog/', pathNot: '^src/catalog/compose\\.ts$' },
      [`^src/(${NOT_CONTEXTS})/`, INDEX],
    ),
    contextThroughIndex({ path: '^src/catalog/compose\\.ts$' }, [`^src/(${NOT_CONTEXTS})/`, INDEX, INFRASTRUCTURE]),
    {
      name: 'browser-no-node-core',
      comment: 'runtime and studio/app run in the browser.',
      severity: 'error',
      from: { path: '^src/(runtime|studio/app)/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'browser-no-infrastructure',
      comment: 'runtime and studio/app import no adapter.',
      severity: 'error',
      from: { path: '^src/(runtime|studio/app)/' },
      to: { path: INFRASTRUCTURE },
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
