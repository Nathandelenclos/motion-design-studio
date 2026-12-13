import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const depcruise = fileURLToPath(new URL('../../node_modules/dependency-cruiser/bin/dependency-cruiser.mjs', import.meta.url))
const config = fileURLToPath(new URL('../../.dependency-cruiser.cjs', import.meta.url))

// Each fixture is a miniature repository with its own src/.
function cruise(fixture) {
  const cwd = fileURLToPath(new URL(`fixtures/${fixture}/`, import.meta.url))
  const { stdout, stderr } = spawnSync(process.execPath, [depcruise, '--config', config, '--output-type', 'json', 'src'], {
    cwd,
    encoding: 'utf8',
  })
  assert.ok(stdout, stderr)
  return JSON.parse(stdout).summary
}

const violations = (fixture) => [...new Set(cruise(fixture).violations.map((v) => `${v.rule.severity} ${v.rule.name}`))]

const cases = [
  ['reports a domain file that imports its own application layer', 'domain-imports-application', 'error domain-stays-pure'],
  ['reports a domain file that imports a Node core module', 'domain-imports-node', 'error domain-stays-pure'],
  ['reports a production domain file that imports a package', 'domain-imports-package', 'error domain-stays-pure'],
  ['reports a production domain file named like a contract suite that imports a package', 'domain-contract-imports-package', 'error domain-stays-pure'],
  ['reports a domain file that imports a shared layer other than domain', 'domain-imports-shared-infrastructure', ['error domain-stays-pure', 'error context-through-index']],
  ['reports a domain test that imports infrastructure', 'domain-test-imports-infrastructure', 'error domain-stays-pure'],
  ['reports a domain test that imports a Node core module', 'domain-test-imports-node', 'error domain-stays-pure'],
  ['reports an application file that imports infrastructure', 'application-imports-infrastructure', 'error inner-layers-stay-inner'],
  ['follows a .js specifier to its TypeScript file', 'application-imports-js-specifier', 'error inner-layers-stay-inner'],
  ['reports an application file that imports the interface layer', 'application-imports-interface', 'error application-no-outer-layer'],
  ['reports an application file that imports the composition root', 'application-imports-composition-root', 'error inner-layers-stay-inner'],
  ['reports an application file that imports an entry point', 'application-imports-entry-point', 'error inner-layers-stay-inner'],
  ['reports an application file that reaches the composition root through a relay', 'application-reaches-composition-root', 'error inner-layers-stay-inner'],
  ['reports an application file that reaches an interface port through another context', 'application-reaches-interface-port', 'error inner-layers-stay-inner'],
  ['reports an application file that imports its own index', 'application-imports-own-index', 'error inner-layers-skip-own-index'],
  ['reports a context index that exposes an interface file other than commands', 'index-exposes-interface-port', 'error index-exposes-only-commands'],
  ['reports a context index that exposes infrastructure', 'index-exposes-infrastructure', 'error index-hides-infrastructure'],
  ['reports a context that imports another context past its index', 'context-imports-deep', 'error context-through-index'],
  ['reports a catalog file that imports a context past its index', 'catalog-imports-deep', 'error context-through-index'],
  ['reports a runtime file that imports a node: module', 'runtime-imports-node', 'error browser-no-node-core'],
  ['reports a studio app file that imports a bare core module', 'studio-app-imports-core', 'error browser-no-node-core'],
  ['reports a runtime file that imports infrastructure', 'runtime-imports-infrastructure', 'error browser-no-infrastructure'],
  ['reports runtime value imports from the render application', 'runtime-imports-render', 'error runtime-no-node-entry-points'],
  ['reports runtime value imports from the script application', 'runtime-imports-script', 'error runtime-no-node-entry-points'],
  ['reports an entry point that imports a context without the catalog', 'cli-imports-context', 'error entry-point-through-catalog'],
  ['reports a circular dependency', 'circular', 'error no-circular'],
  ['warns about an interface file that imports its domain', 'interface-imports-domain', 'warn interface-through-application'],
]

for (const [behaviour, fixture, expected] of cases) {
  test(behaviour, () => assert.deepEqual(violations(fixture).sort(), [expected].flat().sort()))
}

test('accepts a layout that follows every rule', () => {
  const { violations: found, totalCruised } = cruise('compliant')
  assert.ok(totalCruised > 0, 'no file was cruised')
  assert.deepEqual(found, [])
})

test('lets domain tests import packages', () => {
  const { violations: found, totalCruised } = cruise('domain-test-imports-package')
  assert.ok(totalCruised >= 2, 'the test files were not cruised')
  assert.deepEqual(found, [])
})

test('passes the lint script when src/ does not exist', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'depcruise-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const script = fileURLToPath(new URL('../../scripts/lint-architecture.js', import.meta.url))
  assert.equal(spawnSync(process.execPath, [script], { cwd }).status, 0)
})
