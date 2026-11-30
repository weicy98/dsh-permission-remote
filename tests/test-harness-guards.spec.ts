import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

/**
 * `lib/` is committed because it is what the published package runs, so it can
 * silently fall behind `src/` — and the tests that read `lib/` cannot see that,
 * because they assert against the old text. `scripts/check-lib.mjs` closes that
 * gap by rebuilding into memory and comparing bytes.
 *
 * These tests run the real script in a scratch tree so the decision is proven
 * end to end, not just the comparison helper.
 *
 * The gate's own rules live in `tests/test-gate-rules.spec.ts` and drive the pure
 * `judge()` function: Node refuses a nested `node --test` from inside a test
 * ("run() is being called recursively within a test file"), so spawning one here
 * would test Node's guard instead of this repository's.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/**
 * A scratch copy of everything `check-lib.mjs` reads, with an optional edit.
 *
 * It lives INSIDE the repository on purpose: `build.mjs` imports `esbuild`, and a
 * tree under `os.tmpdir()` has no `node_modules` on its resolution path. Keeping
 * it here makes the copy resolve the same dependencies the real tree does, so the
 * test exercises `check-lib` rather than the module loader.
 */
function scratchTree(mutate?: (dir: string) => void): string {
  const dir = mkdtempSync(join(ROOT, '.check-lib-'))
  // `locale/` is imported by the client entry, so a copy without it cannot build.
  for (const entry of ['src', 'scripts', 'lib', 'locale', 'package.json']) {
    cpSync(join(ROOT, entry), join(dir, entry), { recursive: true })
  }
  mutate?.(dir)
  return dir
}

function runCheck(dir: string) {
  return spawnSync(process.execPath, [join(dir, 'scripts/check-lib.mjs')], { cwd: dir, encoding: 'utf8' })
}

test('check:lib accepts a lib/ that matches src/', () => {
  const dir = scratchTree()
  try {
    const result = runCheck(dir)
    assert.equal(result.status, 0, `a fresh tree was refused:\n${result.stderr}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('check:lib refuses a lib/ that drifted from src/', () => {
  const dir = scratchTree(target => {
    // One appended newline is exactly the kind of drift a hand-edit leaves.
    const file = join(target, 'lib/index.js')
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n`)
  })
  try {
    const result = runCheck(dir)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /lib\/index\.js is stale/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('check:lib refuses a missing lib/ artifact', () => {
  const dir = scratchTree(target => rmSync(join(target, 'lib/client.js')))
  try {
    const result = runCheck(dir)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /lib\/client\.js is missing/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('check:lib --write restores a drifted lib/', () => {
  const dir = scratchTree(target => {
    const file = join(target, 'lib/index.js')
    writeFileSync(file, '// garbage\n')
  })
  try {
    const result = spawnSync(process.execPath, [join(dir, 'scripts/check-lib.mjs'), '--write'], {
      cwd: dir, encoding: 'utf8',
    })
    assert.equal(result.status, 0, `--write failed:\n${result.stderr}`)
    // Rebuilding made it match, so a plain check now passes.
    assert.equal(runCheck(dir).status, 0, '--write did not produce a matching lib/')
    // And it wrote the real bundle, not a placeholder.
    assert.match(readFileSync(join(dir, 'lib/index.js'), 'utf8'), /window\.__ModuleLoader__|dsh-permission-remote/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})