// This wrapper exists because src/ does not exist yet and depcruise fails on a missing folder.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

if (existsSync('src')) {
  const depcruise = fileURLToPath(new URL('../node_modules/dependency-cruiser/bin/dependency-cruiser.mjs', import.meta.url))
  const config = fileURLToPath(new URL('../.dependency-cruiser.cjs', import.meta.url))
  process.exitCode = spawnSync(process.execPath, [depcruise, '--config', config, 'src'], { stdio: 'inherit' }).status ?? 1
}
