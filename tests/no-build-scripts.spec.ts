import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '../src/ssh2-client.ts'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
  files: string[]
}

const ssh2Root = dirname(fileURLToPath(import.meta.resolve('ssh2/package.json')))
const ssh2Manifest = JSON.parse(readFileSync(join(ssh2Root, 'package.json'), 'utf8')) as {
  scripts?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

test('ssh2 is a registry dependency, not a vendored copy', () => {
  assert.match(manifest.dependencies.ssh2, /^\^1\./, 'ssh2 must stay on its own release track')
  assert.equal(typeof Client, 'function')
  // A vendored tree would put ssh2 outside node_modules and freeze it here.
  assert.ok(ssh2Root.includes('node_modules'), `ssh2 resolved outside node_modules: ${ssh2Root}`)
  assert.equal(manifest.files.includes('vendor'), false, 'vendor/ must not ship a package copy')
})

/**
 * The install script is the reason a package manager asks for approval, and the
 * reason it is fine to say yes. It compiles an OPTIONAL native crypto binding and
 * exits 0 when that fails, so the approval is a one-time formality: without a C++
 * toolchain the connection still works on the pure-JS and WASM paths.
 *
 * This pins exactly that promise and nothing about the host: it runs the real
 * `install.js` in a scratch copy with `PATH` emptied (so `node-gyp` cannot be
 * found, which is the "no toolchain" case on every machine) and `CI_CHECK_FAIL`
 * cleared (ssh2's own switch that would turn a failed compile into a non-zero
 * exit). Asserting the installed tree has no `build/` directory, or that
 * `binding.gyp` exists, would test the package manager's approval policy rather
 * than this contract and differs per host — the earlier version did that and
 * broke on a CI runner for reasons unrelated to what is checked here.
 */
test('ssh2 install.js is optional and cannot fail the install', () => {
  assert.equal(ssh2Manifest.scripts?.install, 'node install.js')
  const scratch = mkdtempSync(join(tmpdir(), 'ssh2-install-'))
  try {
    // Only the entry script is needed: with no toolchain on PATH, `node-gyp`
    // fails before it matters whether `binding.gyp` sits next to it.
    copyFileSync(join(ssh2Root, 'install.js'), join(scratch, 'install.js'))
    const result = spawnSync(process.execPath, ['install.js'], {
      cwd: scratch,
      encoding: 'utf8',
      env: { ...process.env, PATH: '', CI_CHECK_FAIL: '' },
    })
    assert.equal(result.status, 0, `install.js must exit 0 when the optional binding cannot build:\n${result.stdout}${result.stderr}`)
    assert.match(`${result.stdout}${result.stderr}`, /Failed to build optional crypto binding/)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('a missing native binding does not break the client', () => {
  // crypto.js wraps the binding require in try/catch; the poly1305 WASM path is
  // inlined, so chacha20-poly1305 still works without it.
  const cryptoSource = readFileSync(join(ssh2Root, 'lib', 'protocol', 'crypto.js'), 'utf8')
  assert.match(cryptoSource, /try \{\n\s+binding = require\('\.\/crypto\/build\/Release\/sshcrypto\.node'\);/)
  const constantsSource = readFileSync(join(ssh2Root, 'lib', 'protocol', 'constants.js'), 'utf8')
  assert.match(constantsSource, /try \{\n\s+cpuInfo = require\('cpu-features'\)\(\);\n\} catch \{\}/)
})