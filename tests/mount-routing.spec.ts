import assert from 'node:assert/strict'
import test from 'node:test'

import { absolutePlaceholder, createHarness } from './helpers/remote-fs-harness.ts'

/**
 * The filesystem seam ignores mounts completely.
 *
 * The mount exists so that LOCAL consumers — the left file list, `@` completion,
 * a third-party plugin calling `node:fs` — see the remote tree. The plugin's own
 * tools are not those consumers: they talk to the SSH host so they always see
 * fresh bytes and stay inside the remote sandbox.
 *
 * These tests pin that separation. They replace an earlier suite that asserted
 * the opposite (a mount diverting `ctx.fs` reads to the local backend); that
 * behaviour was deliberately removed because a mounted read can serve a cached
 * size, and rclone returns `unexpected EOF` → `Input/output error` when another
 * process changed the file in the meantime.
 */

test('a remote read goes to SFTP, never to a local file', async () => {
  const harness = createHarness()
  try {
    harness.setFile('/srv/app/a.ts', 'remote bytes')
    harness.setDir('/srv/app', [{ name: 'a.ts', type: 'file', size: 12 }])
    const resolved = await harness.fs.resolve(absolutePlaceholder('/srv/app/a.ts'), {})
    const text = await harness.fs.readText(resolved, undefined)
    assert.equal(text, 'remote bytes')
    assert.ok(
      harness.poolPaths.includes('/srv/app/a.ts'),
      `expected the SFTP pool to answer, saw ${harness.poolPaths.join(',')}`,
    )
    assert.deepEqual(harness.localReadCalls, [], 'the local backend must not serve a plugin read')
  } finally {
    harness.remove()
  }
})

test('stat asks the host for attributes', async () => {
  const harness = createHarness()
  try {
    harness.setFile('/srv/app/a.ts', 'remote bytes')
    harness.setDir('/srv/app', [{ name: 'a.ts', type: 'file', size: 12 }])
    const target = await harness.fs.resolve(absolutePlaceholder('/srv/app/a.ts'), {})
    harness.reset()
    await harness.fs.stat(target, undefined)
    // Asserted per call, not "any pool path": a broken route still leaves the
    // other call's path in the buffer, which made the old test always pass.
    assert.ok(harness.poolPaths.length > 0, 'stat reached the host')
    assert.ok(harness.poolPaths.every(p => p.startsWith('/srv/app')), 'and named the remote file')
  } finally {
    harness.remove()
  }
})

test('lstat asks the host for attributes', async () => {
  const harness = createHarness()
  try {
    harness.setFile('/srv/app/a.ts', 'remote bytes')
    harness.setDir('/srv/app', [{ name: 'a.ts', type: 'file', size: 12 }])
    harness.reset()
    await harness.fs.lstat(absolutePlaceholder('/srv/app/a.ts'), {}, undefined)
    assert.ok(harness.poolPaths.includes('/srv/app/a.ts'), 'lstat reached the host for this path')
    assert.deepEqual(harness.localReadCalls, [])
  } finally {
    harness.remove()
  }
})

test('a directory listing is read over SFTP', async () => {
  const harness = createHarness()
  try {
    harness.setDir('/srv/app', [{ name: 'a.ts', type: 'file', size: 12 }])
    const dir = await harness.fs.resolve(absolutePlaceholder('/srv/app'), {})
    harness.reset()
    await harness.fs.listDir(dir, undefined).catch(() => undefined)
    assert.ok(harness.poolPaths.length > 0, 'a listing is fetched from the host')
  } finally {
    harness.remove()
  }
})

test('watch still reports that SFTP cannot watch a directory', async () => {
  const harness = createHarness()
  try {
    harness.setDir('/srv/app', [{ name: 'a.ts', type: 'file', size: 12 }])
    const target = await harness.fs.resolve(absolutePlaceholder('/srv/app'), {})
    const controller = new AbortController()
    // A mount would make this path locally watchable, but the seam does not know
    // about mounts, so the refusal stands. Local consumers get their refresh
    // from the mount itself, not from this call.
    await assert.rejects(
      async () => await harness.fs.watch(target, () => undefined, controller.signal),
      /SFTP has no directory watch/,
    )
  } finally {
    harness.remove()
  }
})

test('a write still runs through the remote path', async () => {
  const harness = createHarness()
  try {
    harness.setFile('/srv/app/a.ts', 'old')
    harness.setDir('/srv/app', [{ name: 'a.ts', type: 'file', size: 3 }])
    const target = await harness.fs.resolve(absolutePlaceholder('/srv/app/a.ts'), {})
    harness.reset()
    // No sandbox policy: the remote write must be denied rather than falling
    // back to the local backend, which a mount would otherwise make writable.
    const outcome = await harness.fs.writeText(target, 'new', undefined, undefined, undefined)
      .then(() => 'resolved', (error: { code?: string }) => error.code ?? 'threw')
    assert.equal(outcome, 'FS_SANDBOX_DENIED')
    assert.deepEqual(harness.localWrites, [], 'a remote write must never reach the local backend')
  } finally {
    harness.remove()
  }
})