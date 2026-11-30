#!/usr/bin/env node
/**
 * Refuse a stale `lib/`.
 *
 * `lib/` is committed because it is what the published package runs
 * (`main`/`exports`), and the plugin host loads it. Source lives in `src/`. The
 * gap between them is this repository's one way to ship the wrong code: edit
 * `src/`, forget `npm run build`, watch every test pass, publish the old bundle.
 *
 * A suite that reads `src/` cannot see that gap, and the tests that do read
 * `lib/` cannot see it either — they assert against whatever the bundle said
 * last time, which is exactly the stale text.
 *
 * The check rebuilds into memory and compares bytes. `scripts/build.mjs` is
 * deterministic (same input, byte-identical output), so equality is the correct
 * test and mtime heuristics are not needed.
 *
 * Usage:
 *   node scripts/check-lib.mjs          # exit 1 when lib/ is stale or missing
 *   node scripts/check-lib.mjs --write  # rebuild lib/ from src/
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildArtifacts, root, writeArtifacts } from './build.mjs'

/** One artifact: the file build.mjs writes, and the field it comes from. */
const ARTIFACTS = [
  { name: 'lib/index.js', field: 'hostText' },
  { name: 'lib/client.js', field: 'clientText' },
  { name: 'lib/ptc-shim.mjs', field: 'shimText' },
]

const write = process.argv.includes('--write')
const artifacts = await buildArtifacts()

const missing = []
const stale = []
for (const artifact of ARTIFACTS) {
  const expected = artifacts[artifact.field]
  if (typeof expected !== 'string') throw new Error(`build produced no ${artifact.field}`)
  let actual
  try {
    actual = await readFile(join(root, artifact.name), 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    missing.push(artifact.name)
    continue
  }
  if (actual !== expected) stale.push(artifact.name)
}

if (missing.length === 0 && stale.length === 0) {
  if (write) console.log('check-lib: lib/ already matches src/')
  process.exit(0)
}

if (write) {
  await writeArtifacts(artifacts)
  console.log(`check-lib: rebuilt ${[...missing, ...stale].join(', ')}`)
  process.exit(0)
}

const what = [
  ...missing.map(name => `${name} is missing`),
  ...stale.map(name => `${name} is stale`),
]
console.error(`check-lib: ${what.join(', ')}.`)
console.error('check-lib: lib/ is committed because the published package runs it, so a stale')
console.error('check-lib: bundle ships code no test here covers and no reviewer sees. Run `npm run build`.')
process.exit(1)