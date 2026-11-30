#!/usr/bin/env node
/**
 * Run the test suite and refuse a run that proved less than it looks.
 *
 * `node --test` exits 0 when tests are skipped, when its file pattern matches
 * nothing, and when a test file registers no tests. The suite skips for three
 * environmental reasons — missing official packages, missing bash, missing `rg`
 * — and each skipped test proves nothing about this build. Historically the only
 * place that noticed was `scripts/upgrade.mjs`, so `npm test` itself could
 * report a green run built out of skips.
 *
 * This wrapper keeps the raw `node --test` output (the reasons print next to
 * each test) and turns a skip, an empty run, or a crash into a non-zero exit
 * with a message naming the fix.
 *
 * Usage: node scripts/test-gate.mjs [--require-official] [test-file ...]
 */
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { testCounts } from './cli-common.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')

/**
 * Decide the exit code for one completed run.
 *
 * Pure, so the rules can be tested without spawning a nested `node --test`
 * (which Node refuses: it detects the recursive run and skips the files).
 *
 * @param {{status: number | null, stdout: string, stderr: string, error?: Error}} run
 * @returns {{code: number, why?: string}}
 */
export function judge(run) {
  if (run.error !== undefined) return { code: 1, why: `the suite could not run: ${run.error.message}` }
  const counts = testCounts(`${run.stdout}\n${run.stderr}`)
  if (counts === undefined) return { code: 1, why: 'the suite produced no summary, so it proved nothing.' }
  if ((counts.tests ?? 0) === 0) {
    return {
      code: 1,
      why: 'the suite matched zero tests, so it proved nothing.\n'
        + '`tests/` is not published with this plugin; run the gate from a source checkout.',
    }
  }
  if ((counts.skipped ?? 0) > 0) {
    return {
      code: 1,
      why: `${counts.skipped} test(s) were skipped, so they did not prove anything.\n`
        + 'The reason is printed next to each skipped test above.\n'
        + 'Install what it names (official DSH tool packages, bash, rg) and rerun.',
    }
  }
  if ((counts.fail ?? 0) > 0 || run.status !== 0) {
    // `status` is null when the child died from a signal. `process.exit(null)`
    // exits 0, so normalize: any non-clean death must be a non-zero code.
    const code = typeof run.status === 'number' && run.status !== 0 ? run.status : 1
    const reason = run.status === null ? 'the suite was killed before it finished' : `the suite failed (${counts.pass ?? 0} passed, ${counts.fail ?? 0} failed).`
    return { code, why: reason }
  }
  return { code: 0 }
}

// Only run when invoked as a CLI; importing for `judge()` must not start a suite.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const requireOfficial = process.argv.includes('--require-official')
  const files = process.argv.slice(2).filter(value => !value.startsWith('--'))
  const pattern = files.length > 0 ? files : ['tests/*.spec.ts']

  const env = { ...process.env }
  if (requireOfficial) env.DSH_REQUIRE_OFFICIAL_TOOLS = '1'

  const run = spawnSync(
    process.execPath,
    ['--experimental-transform-types', '--test', ...pattern],
    { cwd: root, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 },
  )

  // Stream the suite's own output so the skip reasons and failures stay visible.
  if (run.stdout) process.stdout.write(run.stdout)
  if (run.stderr) process.stderr.write(run.stderr)

  const verdict = judge(run)
  if (verdict.code !== 0) {
    console.error(`test-gate: ${verdict.why}`)
    // Some CI log collectors keep only part of a large step output, and the
    // assertion detail is the tail of node --test's stdout. Re-emit the last
    // lines so the reason survives regardless of how the log is captured.
    const tail = `${run.stdout}\n${run.stderr}`.trimEnd().split('\n').slice(-40).join('\n')
    if (tail.length > 0) console.error(`test-gate: last lines of the run:\n${tail}`)
  }
  process.exit(verdict.code)
}