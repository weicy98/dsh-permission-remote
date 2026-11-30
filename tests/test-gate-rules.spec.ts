import assert from 'node:assert/strict'
import { judge } from '../scripts/test-gate.mjs'
import { testCounts } from '../scripts/cli-common.mjs'
import test from 'node:test'

/**
 * `npm test` and `npm run test:ci` are only trustworthy if a run that proved
 * nothing is refused. Three ways a run proves nothing while `node --test` still
 * exits 0:
 *
 *  - every test skipped (missing official packages / bash / rg),
 *  - the file pattern matched no test at all,
 *  - no summary line was produced (a crash before the runner reports).
 *
 * These drive `judge()` directly rather than spawning `node --test`: Node refuses
 * a nested test run from inside a test ("run() is being called recursively"), and
 * the decision is what needs pinning, not the child process. The child path is
 * covered by `npm test` itself on every commit.
 */

/** A `node --test` summary block, as the gate parses it. */
function summary(counts: { tests: number, pass: number, fail?: number, skipped?: number }): string {
  const skipped = counts.skipped ?? 0
  const fail = counts.fail ?? 0
  return [
    '✔ something (1ms)',
    `ℹ tests ${counts.tests}`,
    'ℹ suites 0',
    `ℹ pass ${counts.pass}`,
    `ℹ fail ${fail}`,
    'ℹ cancelled 0',
    `ℹ skipped ${skipped}`,
    'ℹ todo 0',
    'ℹ duration_ms 1',
  ].join('\n')
}

test('a fully skipped run is refused', () => {
  const verdict = judge({ status: 0, stdout: summary({ tests: 3, pass: 0, skipped: 3 }), stderr: '' })
  assert.equal(verdict.code, 1)
  assert.match(verdict.why ?? '', /3 test\(s\) were skipped/u)
})

test('a partially skipped run is refused', () => {
  // The dangerous shape: most tests ran, one silently did not.
  const verdict = judge({ status: 0, stdout: summary({ tests: 20, pass: 19, skipped: 1 }), stderr: '' })
  assert.equal(verdict.code, 1)
  assert.match(verdict.why ?? '', /skipped/u)
})

test('a pattern that matched nothing is refused', () => {
  const verdict = judge({ status: 0, stdout: summary({ tests: 0, pass: 0 }), stderr: '' })
  assert.equal(verdict.code, 1)
  assert.match(verdict.why ?? '', /zero tests/u)
})

test('a run with no summary at all is refused', () => {
  const verdict = judge({ status: 0, stdout: 'something went sideways', stderr: '' })
  assert.equal(verdict.code, 1)
  assert.match(verdict.why ?? '', /no summary/u)
})

test('a run killed by a signal is refused, not treated as success', () => {
  // `process.exit(null)` exits 0, so a null status would silently pass the gate
  // even though the suite never reported. Every non-clean death must be non-zero.
  const clean = summary({ tests: 5, pass: 5 })
  const verdict = judge({ status: null, stdout: clean, stderr: '' })
  assert.equal(verdict.code, 1)
  assert.match(verdict.why ?? '', /killed/u)
})

test('a crash is refused and keeps the status', () => {
  const verdict = judge({ status: 7, stdout: '', stderr: '', error: new Error('spawn failed') })
  assert.equal(verdict.code, 1)
  assert.match(verdict.why ?? '', /could not run/u)
})

test('a real failure is refused', () => {
  const verdict = judge({ status: 1, stdout: summary({ tests: 10, pass: 9, fail: 1 }), stderr: '' })
  assert.equal(verdict.code, 1)
  assert.match(verdict.why ?? '', /failed/u)
})

test('a clean run is accepted', () => {
  const verdict = judge({ status: 0, stdout: summary({ tests: 1023, pass: 1023 }), stderr: '' })
  assert.equal(verdict.code, 0)
  assert.equal(verdict.why, undefined)
})

test('the summary parser takes the LAST block, not the first look-alike', () => {
  // A test name like `  tests 3` appearing mid-output used to win the match and
  // turn a failing run into a passing count.
  const noisy = ['  tests 3', '✔ real (1ms)', summary({ tests: 12, pass: 10, fail: 2 })].join('\n')
  const counts = testCounts(noisy)
  assert.equal(counts?.tests, 12)
  assert.equal(counts?.fail, 2)
})