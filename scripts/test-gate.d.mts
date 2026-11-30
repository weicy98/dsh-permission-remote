/**
 * The outcome of one `node --test` run, reduced to an exit code.
 *
 * `scripts/test-gate.mjs` wraps the suite because `node --test` exits 0 for
 * skipped tests, for a pattern that matched nothing, and for a run that produced
 * no summary. Any of those would certify a build nothing exercised.
 */

export interface RunOutcome {
  /** The child's exit status, or `null` when it was killed by a signal. */
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
  /** Set by `spawnSync` when the child could not be started at all. */
  readonly error?: Error
}

export interface Verdict {
  /** 0 only for a run that passed at least one test and skipped none. */
  readonly code: number
  /** Why the run was refused; absent when it was accepted. */
  readonly why?: string
}

/**
 * Decide the exit code for one completed run.
 *
 * Pure, so the rules can be tested without spawning a nested `node --test` (Node
 * refuses a recursive run from inside a test file).
 *
 * @param run a finished `spawnSync` result
 * @returns the exit code, and the reason when it is not 0
 */
export declare function judge(run: RunOutcome): Verdict