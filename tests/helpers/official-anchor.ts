/**
 * Locate the official DSH packages these integration specs run against.
 *
 * Several specs need the real `@deepseek-ai/dsh-*` packages rather than stubs,
 * because the point is to prove the plugin against the official code path. They
 * each used to derive the DSH root themselves as
 *
 *   dirname(process.execPath)/../lib/node_modules/@deepseek-ai/dsh
 *
 * which only holds for a global `npm i -g` install. On a GitHub runner the
 * interpreter lives in `$RUNNER_TOOL_CACHE`, so that anchor does not exist and
 * every one of these specs skips — silently, historically. With a test gate that
 * refuses skips, that turns into a release that can never be cut from CI.
 *
 * `src/upstream-worker.ts` already knows how to find a DSH install for the
 * runtime (it walks up from the process and honours `DSH_INSTALL_ROOT`), so CI
 * only has to export that variable once. This helper is the single place specs
 * go through, so a layout change is fixed once instead of in four files.
 */
import { createRequire } from 'node:module'
import { locateDshRoot } from '../../src/upstream-worker.ts'

/** The DSH package root these specs should load official packages from. */
export function dshPackageRoot(): string | undefined {
  try {
    return locateDshRoot(process.env).root
  } catch {
    return undefined
  }
}

/**
 * Resolve one official package module, or `undefined` when it is not installed.
 *
 * `require.resolve` throws synchronously for an absent package; the caller wants
 * "not available" rather than an exception, and the returned promise keeps that
 * decision inside the promise instead of before it.
 */
export async function loadOfficial(module: string): Promise<any | undefined> {
  const root = dshPackageRoot()
  if (root === undefined) return undefined
  try {
    const require = createRequire(`${root}/package.json`)
    const { pathToFileURL } = await import('node:url')
    return await import(pathToFileURL(require.resolve(module)).href)
  } catch {
    return undefined
  }
}
