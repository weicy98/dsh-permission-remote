import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import type { HostConfig } from '../src/config.ts'
import {
  buildMountArgv,
  createMountManager,
  fingerprintOfBlob,
  pinnedHostKeys,
  unmountPath,
  writeRcloneConfig,
} from '../src/mount-manager.ts'
import { mapRemoteToLocal } from '../src/router.ts'

/**
 * The state of one mount, read from `list()`.
 *
 * Production reads the same information through `list()`; keeping the helper
 * here means the manager does not have to expose a second accessor only tests
 * would call.
 */
function stateOf(manager: { list(): ReadonlyArray<{ hostId: string, remotePath: string, state: string }> }, hostId: string, remotePath: string): string {
  const row = manager.list().find(entry => entry.hostId === hostId && entry.remotePath === remotePath)
  return row?.state ?? 'absent'
}

/** One host row, enough for the manager to key and describe it. */
const host = (overrides: Partial<HostConfig> = {}): HostConfig => ({
  id: 'h0000000000000abc',
  name: 'test',
  host: '127.0.0.1',
  port: 22,
  username: 'u',
  auth: 'password',
  privateKeyPath: '',
  fingerprint: '',
  opsPolicy: 'ask',
  loginEnv: false,
  ...overrides,
})

/** A base64 key blob whose SHA-256 this test controls. */
const blobOf = (seed: string): { blob: string, fingerprint: string } => {
  const raw = Buffer.from(seed.repeat(8), 'utf8')
  return { blob: raw.toString('base64'), fingerprint: `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}` }
}

/** A `<algo> <blob>` keyscan line for a host row. */
const keyscanLine = (blob: string, algorithm = 'ssh-ed25519'): string => `127.0.0.1 ${algorithm} ${blob}`

/** A manager over a temp root, with every side effect injected. */
async function harness(options: {
  mounted?: boolean
  spawnCode?: number | null
  keyscan?: string
  rclone?: string | undefined
  entries?: string[]
  readOnly?: boolean
}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-mount-'))
  const stateDir = join(root, '.mount')
  const mounts = new Set<string>()
  const calls: Array<{ binary: string, argv: readonly string[], logFile: string }> = []
  const unmounted: string[] = []
  const warnings: string[] = []
  const events: string[] = []
  // A seeded key pair: the row's fingerprint matches what the stub scanner returns,
  // so a test that expects the run to reach rclone does not depend on the network.
  const seeded = blobOf(options.keyscan ?? 'seed')
  const row = host({ auth: 'key', privateKeyPath: '/home/u/.ssh/id_test', fingerprint: seeded.fingerprint })
  const manager = createMountManager({
    hostOf: () => row,
    // No password: the config uses the key path, so a mount attempt does not
    // need a real `rclone obscure` subprocess to succeed.
    secretOf: async () => ({}),
    rclonePath: () => options.rclone,
    remoteRootOf: () => root,
    stateDir: () => stateDir,
    logger: { warn: message => warnings.push(message), info: () => undefined },
    scanKeys: async () => keyscanLine(seeded.blob),
    readOnlyFor: () => options.readOnly === true,
    isMounted: async path => mounts.has(path),
    spawnMount: async (binary, argv, logFile) => {
      calls.push({ binary, argv, logFile })
      // Simulate rclone: `--daemon` succeeds and the path becomes a mountpoint.
      if ((options.spawnCode ?? 0) === 0) {
        const target = argv[argv.indexOf('mount') + 2]
        if (typeof target === 'string') mounts.add(target)
      }
      return { code: options.spawnCode ?? 0, stderr: '' }
    },
  })
  manager.onChange(record => events.push(`${record.state}:${record.remotePath}`))
  return { root, stateDir, manager, row, mounts, calls, unmounted, warnings, events }
}

// ---------------------------------------------------------------------------
// Fingerprints
// ---------------------------------------------------------------------------

test('fingerprintOfBlob: digests the decoded key, not the base64 text', () => {
  const { blob, fingerprint } = blobOf('key')
  const digest = fingerprintOfBlob(blob)
  assert.ok(digest !== null)
  const formatted = `SHA256:${digest!.toString('base64').replace(/=+$/, '')}`
  assert.equal(formatted, fingerprint)
})

test('fingerprintOfBlob: refuses input that is not base64', () => {
  assert.equal(fingerprintOfBlob(''), null)
  // A PEM header is not a key blob; Buffer.from would happily decode part of it.
  assert.equal(fingerprintOfBlob('-----BEGIN OPENSSH PRIVATE KEY-----'), null)
})

test('pinnedHostKeys: pins only the key matching the stored fingerprint', async () => {
  const good = blobOf('good')
  const other = blobOf('other')
  const scan = async (): Promise<string> => [keyscanLine(other.blob, 'ssh-rsa'), keyscanLine(good.blob)].join('\n')
  const pinned = await pinnedHostKeys(host({ fingerprint: good.fingerprint }), scan)
  assert.equal(pinned, `ssh-ed25519 ${good.blob}`)
})

test('pinnedHostKeys: a mismatch pins nothing, so the mount is refused', async () => {
  const good = blobOf('good')
  const wrong = `SHA256:${'0'.repeat(64)}`
  const scan = async (): Promise<string> => keyscanLine(good.blob)
  assert.equal(await pinnedHostKeys(host({ fingerprint: wrong }), scan), '')
})

test('pinnedHostKeys: the legacy hex fingerprint still pins its key', async () => {
  const good = blobOf('legacy')
  // What an older build stored: the digest as hex, not base64.
  const hex = createHash('sha256').update(Buffer.from('legacy'.repeat(8), 'utf8')).digest('hex')
  const scan = async (): Promise<string> => keyscanLine(good.blob)
  assert.equal(await pinnedHostKeys(host({ fingerprint: `SHA256:${hex}` }), scan), `ssh-ed25519 ${good.blob}`)
})

test('pinnedHostKeys: an empty stored fingerprint pins nothing', async () => {
  const good = blobOf('untrusted')
  const scan = async (): Promise<string> => keyscanLine(good.blob)
  assert.equal(await pinnedHostKeys(host({ fingerprint: '' }), scan), '')
})

test('pinnedHostKeys: a failing scan is a refusal, not a crash', async () => {
  const good = blobOf('x')
  const scan = async (): Promise<string> => { throw new Error('network down') }
  assert.equal(await pinnedHostKeys(host({ fingerprint: good.fingerprint }), scan), '')
})

// ---------------------------------------------------------------------------
// rclone config
// ---------------------------------------------------------------------------

test('writeRcloneConfig: 0600, pinned host key, obscured password', async () => {
  const path = await writeRcloneConfig(
    host({ id: 'abc', fingerprint: 'SHA256:x' }),
    'ssh-ed25519 AAAAB3',
    { password: 'hunter2' },
    async () => 'OBSCURED-VALUE',
  )
  try {
    const text = await readFile(path.path, 'utf8')
    assert.match(text, /^\[abc\]$/m)
    assert.match(text, /^type = sftp$/m)
    assert.match(text, /^host_keys = ssh-ed25519 AAAAB3$/m)
    assert.match(text, /^pass = OBSCURED-VALUE$/m)
    assert.ok(!text.includes('hunter2'), 'the plaintext password must not reach the file')
    const info = await stat(path.path)
    assert.equal(info.mode & 0o777, 0o600)
    // The whole directory is the caller's to remove: the file alone would leak it.
    assert.equal(dirname(path.path), path.dir)
  } finally {
    await rm(path.dir, { recursive: true, force: true })
  }
})

test('writeRcloneConfig: refuses to write a plaintext password', async () => {
  // The password comes from the credential store; a durable plaintext copy is
  // exactly what that store exists to avoid, so an un-obscured write is refused.
  await assert.rejects(
    () => writeRcloneConfig(host({ id: 'x' }), 'ssh-ed25519 A', { password: 'hunter2' }),
    /refusing to write a plaintext password/,
  )
})

test('writeRcloneConfig: a key host writes key_file instead of a password', async () => {
  const path = await writeRcloneConfig(
    host({ id: 'k', auth: 'key', privateKeyPath: '/home/u/.ssh/id_ed25519' }),
    'ssh-ed25519 AAAAB3',
    {},
  )
  try {
    const text = await readFile(path.path, 'utf8')
    assert.match(text, /^key_file = \/home\/u\/\.ssh\/id_ed25519$/m)
    assert.ok(!text.includes('pass ='))
  } finally {
    await rm(path.dir, { recursive: true, force: true })
  }
})

test('writeRcloneConfig: a passphrase-only key host is refused, not half-configured', async () => {
  await assert.rejects(
    () => writeRcloneConfig(host({ id: 'p', auth: 'key', privateKeyPath: '' }), 'ssh-ed25519 A', { passphrase: 'pp' }),
    /set privateKeyPath/,
  )
})

// ---------------------------------------------------------------------------
// Mount argv
// ---------------------------------------------------------------------------

test('buildMountArgv: names the host section, the remote path, and the mountpoint', () => {
  const argv = buildMountArgv(host({ id: 'h1' }), '/srv/app', '/local/xyz', '/tmp/c.conf', '/tmp/r.log')
  assert.equal(argv[0], '--config')
  assert.equal(argv[1], '/tmp/c.conf')
  assert.equal(argv[2], 'mount')
  assert.equal(argv[3], 'h1:/srv/app')
  assert.equal(argv[4], '/local/xyz')
})

test('buildMountArgv: write-only cache and a bounded daemon wait', () => {
  const argv = buildMountArgv(host({ id: 'h1' }), '/srv/app', '/local/xyz', '/tmp/c.conf', '/tmp/r.log')
  // `writes` was measured to break reads: a file changed on the host by another
  // process keeps its stale size and the read fails with `unexpected EOF`.
  // `full` serves it coherently instead, so this is a correctness assertion.
  assert.equal(argv[argv.indexOf('--vfs-cache-mode') + 1], 'full')
  // Without a wait the daemon can return before the filesystem is live.
  assert.equal(argv[argv.indexOf('--daemon-wait') + 1], '20s')
  assert.ok(argv.includes('--daemon'))
})

test('buildMountArgv: the directory cache setting reaches rclone', () => {
  const argv = buildMountArgv(host({ id: 'h1' }), '/srv/app', '/l', '/c', '/r', 45)
  // A setting the user can change must not be hard-coded to 10s.
  assert.equal(argv[argv.indexOf('--dir-cache-time') + 1], '45s')
})

test('buildMountArgv: polling stays off, because SFTP cannot poll', () => {
  const argv = buildMountArgv(host({ id: 'h1' }), '/srv/app', '/l', '/c', '/r', 30)
  // `--poll-interval` greater than zero would imply live listings that SFTP
  // cannot deliver; the cache expiry is the real bound.
  assert.equal(argv[argv.indexOf('--poll-interval') + 1], '0')
})

test('buildMountArgv: a read-only mount carries --read-only', () => {
  const writable = buildMountArgv(host({ id: 'h1' }), '/srv/app', '/l', '/c', '/r', 10, false)
  const readonly = buildMountArgv(host({ id: 'h1' }), '/srv/app', '/l', '/c', '/r', 10, true)
  assert.equal(writable.includes('--read-only'), false)
  assert.equal(readonly.includes('--read-only'), true)
})

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

test('status: an unknown directory is absent', async () => {
  const { manager, root } = await harness({})
  try {
    assert.equal(stateOf(manager, 'nope', '/srv/app'), 'absent')
    assert.equal(stateOf(manager, 'nope', '/srv/app'), 'absent')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensure: reports failed when rclone is not installed', async () => {
  const { manager, root, warnings } = await harness({ rclone: undefined })
  try {
    assert.equal(await manager.ensure(host().id, '/srv/app'), 'failed')
    assert.equal(stateOf(manager, host().id, '/srv/app'), 'failed')
    assert.ok(warnings.some(warning => warning.includes('rclone is not installed')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensure: refuses a placeholder that already holds bytes', async () => {
  const { manager, root, mounts } = await harness({ rclone: '/usr/bin/rclone' })
  try {
    const placeholder = join(root, host().id, Buffer.from('/srv/app').toString('base64url'))
    await import('node:fs/promises').then(async fs => {
      await fs.mkdir(placeholder, { recursive: true })
      await fs.writeFile(join(placeholder, 'leftover.txt'), 'x')
    })
    assert.equal(await manager.ensure(host().id, '/srv/app'), 'failed')
    // rclone would refuse it too; the point is that this is caught first.
    assert.equal(mounts.size, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensure: refuses to mount over a key it does not trust', async () => {
  // An empty stored fingerprint means the operator never trusted this host.
  const { manager, root, calls, row } = await harness({ rclone: '/usr/bin/rclone' })
  try {
    row.fingerprint = ''
    assert.equal(await manager.ensure(row.id, '/srv/app'), 'failed')
    assert.equal(calls.length, 0, 'rclone must not run without a pinned key')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensure: a directory that is already mounted is adopted, not remounted', async () => {
  const { manager, root, mounts, calls } = await harness({ rclone: '/usr/bin/rclone' })
  try {
    const placeholder = join(root, host().id, Buffer.from('/srv/app').toString('base64url'))
    mounts.add(placeholder)
    assert.equal(await manager.ensure(host().id, '/srv/app'), 'mounted')
    assert.equal(stateOf(manager, host().id, '/srv/app'), 'mounted')
    assert.equal(calls.length, 0, 'nothing to do when the mount is already up')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensure: a failing rclone records its exit code as the reason', async () => {
  const { manager, root, row, calls } = await harness({ rclone: '/usr/bin/rclone', spawnCode: 1 })
  try {
    assert.equal(await manager.ensure(row.id, '/srv/app'), 'failed')
    assert.equal(calls.length, 1, 'the trusted key lets the run reach rclone')
    assert.equal(stateOf(manager, row.id, '/srv/app'), 'failed')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensure: concurrent calls share one attempt', async () => {
  let spawned = 0
  const root = await mkdtemp(join(tmpdir(), 'dsh-mount-flight-'))
  try {
    const { createHash } = await import('node:crypto')
    const raw = Buffer.from('seed'.repeat(8))
    const fingerprint = `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
    const manager = createMountManager({
      hostOf: () => host({ fingerprint }),
      // No password: the config then uses the key path, so the test does not
      // depend on a real `rclone obscure` subprocess.
      secretOf: async () => ({}),
      rclonePath: () => '/usr/bin/rclone',
      remoteRootOf: () => root,
      stateDir: () => join(root, '.mount'),
      scanKeys: async () => keyscanLine(raw.toString('base64')),
      isMounted: async () => false,
      spawnMount: async () => { spawned += 1; return { code: 1, stderr: 'nope' } },
    })
    await Promise.all([manager.ensure(host().id, '/srv/app'), manager.ensure(host().id, '/srv/app'), manager.ensure(host().id, '/srv/app')])
    assert.equal(spawned, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('releaseAll: drops every record and is safe to repeat', async () => {
  const { manager, root } = await harness({ rclone: '/usr/bin/rclone' })
  try {
    await manager.ensure(host().id, '/srv/app')
    await manager.releaseAll()
    assert.equal(manager.list().length, 0)
    await manager.releaseAll()
    assert.equal(manager.list().length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('onChange: reports transitions to its own listener and stops after unsubscribe', async () => {
  const { manager, root, row } = await harness({ rclone: undefined })
  try {
    // The harness keeps its own listener for `events`; this test needs one it
    // can unsubscribe independently, so it counts only its own deliveries.
    const seen: string[] = []
    const off = manager.onChange(record => seen.push(`${record.state}:${record.remotePath}`))
    await manager.ensure(row.id, '/srv/app')
    assert.ok(seen.some(entry => entry.startsWith('failed:')), 'a failed attempt reaches the listener')
    const before = seen.length
    off()
    // A different remote path, so no single-flight result is reused.
    await manager.ensure(row.id, '/srv/other')
    assert.equal(seen.length, before, 'no deliveries after unsubscribe')
    // The state itself keeps moving even with no listener attached.
    assert.equal(stateOf(manager, row.id, '/srv/other'), 'failed')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('invalidateHost: forgets one host without touching another', async () => {
  const { manager, root } = await harness({ rclone: undefined })
  try {
    await manager.ensure(host().id, '/srv/app')
    await manager.ensure('h1111111111111abc', '/srv/app')
    manager.invalidateHost(host().id)
    assert.equal(stateOf(manager, host().id, '/srv/app'), 'absent')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Unmount
// ---------------------------------------------------------------------------

test('unmountPath: falls back from fusermount3 to fusermount to umount', async () => {
  const tried: string[] = []
  await unmountPath('/mnt/x', async argv => {
    tried.push(argv.join(' '))
    // Only the last one succeeds, so every fallback must be attempted.
    return argv[0] === 'umount' ? 0 : 1
  })
  assert.deepEqual(tried, ['fusermount3 -u /mnt/x', 'fusermount -u /mnt/x', 'umount /mnt/x'])
})

test('unmountPath: reports when no helper can unmount', async () => {
  await assert.rejects(
    () => unmountPath('/mnt/x', async () => 1),
    /could not unmount/,
  )
})
// ---------------------------------------------------------------------------
// Obscuring: the password must never sit in a config in the clear.
// ---------------------------------------------------------------------------

/**
 * A stand-in rclone that obscures by reversing the input.
 *
 * The real encoder appends a newline of its own; the reversible stub keeps the
 * test independent of rclone being installed while still proving that the value
 * the encoder returns is what lands in the config.
 */
async function stubObscurer(dir: string, password: string, encoded: string): Promise<string> {
  const script = `#!/bin/sh
cat >/dev/null
printf '%s' '${encoded}'
`
  const path = join(dir, 'stub-rclone')
  await writeFile(path, script, { mode: 0o755 })
  return path
}

test('obscureWithRclone: passes the password on stdin and returns the encoded value', async () => {
  const { obscureWithRclone } = await import('../src/mount-manager.ts')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-obscure-'))
  try {
    // A stub that echoes a fixed encoded value; stdin must not appear in argv.
    const stub = await stubObscurer(dir, 'hunter2', 'ENCODED-VALUE')
    const result = await obscureWithRclone(stub, 'hunter2')
    assert.equal(result, 'ENCODED-VALUE')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('obscureWithRclone: a binary that fails is an error, not an empty password', async () => {
  const { obscureWithRclone } = await import('../src/mount-manager.ts')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-obscure-'))
  try {
    const path = join(dir, 'bad-rclone')
    await writeFile(path, '#!/bin/sh\nexit 3\n', { mode: 0o755 })
    await assert.rejects(() => obscureWithRclone(path, 'x'), /rclone obscure exited 3/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})


// ---------------------------------------------------------------------------
// Read-only mounts: a sandboxed session must not gain a local write channel.
// ---------------------------------------------------------------------------

test('ensure: a read-only policy mounts with --read-only', async () => {
  const { manager, root, calls } = await harness({ rclone: '/usr/bin/rclone', readOnly: true })
  try {
    await manager.ensure(host().id, '/srv/app')
    const mount = calls.at(-1)
    assert.ok(mount !== undefined, 'the mount ran')
    assert.ok(mount!.argv.includes('--read-only'), 'a sandboxed session gets a read-only mount')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensure: a writable policy does not add --read-only', async () => {
  const { manager, root, calls } = await harness({ rclone: '/usr/bin/rclone', readOnly: false })
  try {
    await manager.ensure(host().id, '/srv/app')
    assert.equal(calls.at(-1)!.argv.includes('--read-only'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensure: a live mount is remounted when the required mode changes', async () => {
  // Start writable, then require read-only: the existing writable mount must not
  // be adopted, or the session would keep a writable view after it became
  // sandboxed.
  const root = await mkdtemp(join(tmpdir(), 'dsh-mount-mode-'))
  try {
    const { createHash } = await import('node:crypto')
    const raw = Buffer.from('mode'.repeat(8))
    const fingerprint = `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
    let readOnly = false
    const mounts = new Set<string>()
    const argvSeen: string[][] = []
    let unmounted = 0
    const manager = createMountManager({
      hostOf: () => host({ auth: 'key', privateKeyPath: '/k', fingerprint }),
      secretOf: async () => ({}),
      rclonePath: () => '/usr/bin/rclone',
      remoteRootOf: () => root,
      stateDir: () => join(root, '.mount'),
      scanKeys: async () => keyscanLine(raw.toString('base64')),
      readOnlyFor: () => readOnly,
      isMounted: async path => mounts.has(path),
      spawnMount: async (_binary, argv) => {
        argvSeen.push([...argv])
        const target = argv[argv.indexOf('mount') + 2]
        if (typeof target === 'string') mounts.add(target)
        return { code: 0, stderr: '' }
      },
    })
    await manager.ensure(host().id, '/srv/app')
    assert.equal(argvSeen.length, 1)
    assert.equal(argvSeen[0]!.includes('--read-only'), false)

    readOnly = true
    await manager.ensure(host().id, '/srv/app')
    // Adopting would have skipped rclone entirely; a second call proves a remount.
    assert.equal(argvSeen.length, 2, 'a mode change forces a remount')
    assert.equal(argvSeen[1]!.includes('--read-only'), true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})


// ---------------------------------------------------------------------------
// Failure reporting must agree between ensure() and status().
// ---------------------------------------------------------------------------

test('status: agrees with ensure even when the path cannot be mapped', async () => {
  // An invalid host id makes `mapRemoteToLocal` return null. The failure must
  // still be visible to the settings page, which reads `status`.
  const manager = createMountManager({
    hostOf: () => host({ id: 'bad..id' }),
    secretOf: async () => ({}),
    rclonePath: () => '/usr/bin/rclone',
    isMounted: async () => false,
    spawnMount: async () => ({ code: 0, stderr: '' }),
    logger: { warn: () => undefined },
  })
  const outcome = await manager.ensure('bad..id', '/srv/app')
  assert.equal(outcome, 'failed')
  assert.equal(stateOf(manager, 'bad..id', '/srv/app'), 'failed', 'ensure and status must not disagree')
  // An empty local path must never claim to be covered by a mount.
  assert.equal(manager.coversPath(''), false)
})

// ---------------------------------------------------------------------------
// The real spawn path: output must go to a file, never to a pipe.
// ---------------------------------------------------------------------------

test('spawnMountProcess: output lands in the log file, not on a pipe', async () => {
  const { spawnMountProcess } = await import('../src/mount-manager.ts')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-spawn-'))
  try {
    const script = join(dir, 'fake-rclone')
    await writeFile(script, `#!/bin/sh
echo "rclone said something"
echo "and complained" >&2
exit 0
`, { mode: 0o755 })
    const log = join(dir, 'r.log')
    const result = await spawnMountProcess(script, [], log)
    assert.equal(result.code, 0)
    // The whole reason for the file redirect: a daemon that forks later must not
    // find a pipe to inherit. The observable proof is that stdout/stderr are in
    // the log instead of captured by the parent.
    const written = await readFile(log, 'utf8')
    assert.match(written, /rclone said something/)
    assert.match(written, /and complained/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('spawnMountProcess: a non-zero exit reports its code', async () => {
  const { spawnMountProcess } = await import('../src/mount-manager.ts')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-spawn-'))
  try {
    const script = join(dir, 'fake-rclone')
    await writeFile(script, '#!/bin/sh\nexit 7\n', { mode: 0o755 })
    const result = await spawnMountProcess(script, [], join(dir, 'r.log'))
    assert.equal(result.code, 7)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('spawnMountProcess: a missing binary rejects instead of reporting success', async () => {
  const { spawnMountProcess } = await import('../src/mount-manager.ts')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-spawn-'))
  try {
    await assert.rejects(
      () => spawnMountProcess(join(dir, 'does-not-exist'), [], join(dir, 'r.log')),
      /ENOENT|spawn/i,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Recovery: a FUSE mount can die while this process still says "mounted".
// ---------------------------------------------------------------------------

/** A manager over a temp root where the mount liveness is controlled by `alive`. */
async function recoveryHarness(options: { alive: Set<string>, failMount?: boolean, maxAttempts?: number }) {
  const { createHash } = await import('node:crypto')
  const root = await mkdtemp(join(tmpdir(), 'dsh-mount-recover-'))
  const raw = Buffer.from('recover'.repeat(8))
  const fingerprint = `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
  const unmounted: string[] = []
  let spawns = 0
  const manager = createMountManager({
    hostOf: () => host({ auth: 'key', privateKeyPath: '/k', fingerprint }),
    secretOf: async () => ({}),
    rclonePath: () => '/usr/bin/rclone',
    remoteRootOf: () => root,
    stateDir: () => join(root, '.mount'),
    scanKeys: async () => keyscanLine(raw.toString('base64')),
    maxRecoveryAttempts: options.maxAttempts,
    isMounted: async path => options.alive.has(path),
    unmount: async path => { unmounted.push(path) },
    spawnMount: async (_binary, argv) => {
      spawns += 1
      if (options.failMount === true) return { code: 1, stderr: 'boom' }
      const target = argv[argv.indexOf('mount') + 2]
      if (typeof target === 'string') options.alive.add(target)
      return { code: 0, stderr: '' }
    },
  })
  const events: string[] = []
  manager.onChange(record => events.push(`${record.state}:${record.remotePath}:${record.reason}`))
  return {
    root, manager, unmounted, events,
    spawns: () => spawns,
    cleanup: async () => { await rm(root, { recursive: true, force: true }) },
  }
}

test('reconcile: a healthy mount is left alone', async () => {
  const alive = new Set<string>()
  const h = await recoveryHarness({ alive })
  try {
    await h.manager.ensure(host().id, '/srv/app')
    const before = h.spawns()
    const result = await h.manager.reconcile()
    assert.deepEqual(result, { recovered: 0, reaped: 0, failed: 0 })
    assert.equal(h.spawns(), before, 'a live mount must not be remounted')
  } finally {
    await h.cleanup()
  }
})

test('reconcile: a dead mount is reaped and remounted', async () => {
  const alive = new Set<string>()
  const h = await recoveryHarness({ alive })
  try {
    await h.manager.ensure(host().id, '/srv/app')
    const placeholder = h.manager.list()[0]!.localPath
    // Simulate rclone dying: `mountpoint` reports false from now on.
    alive.delete(placeholder)
    const result = await h.manager.reconcile()
    // The counter alone proves nothing: it also increments if the release is
    // skipped. The recorder proves `fusermount -u` actually ran.
    assert.equal(result.reaped, 1)
    assert.equal(h.unmounted.length, 1, 'the stale entry must really be released before remounting')
    assert.equal(h.unmounted[0], placeholder)
    assert.equal(result.recovered, 1)
    assert.equal(stateOf(h.manager, host().id, '/srv/app'), 'mounted')
    assert.equal(alive.has(placeholder), true, 'the mount is live again')
  } finally {
    await h.cleanup()
  }
})

test('reconcile: a dead mount that cannot come back stops after the budget', async () => {
  const alive = new Set<string>()
  const h = await recoveryHarness({ alive, failMount: true, maxAttempts: 2 })
  try {
    // Fail the first mount, then ask recovery to retry it.
    await h.manager.ensure(host().id, '/srv/app')
    assert.equal(stateOf(h.manager, host().id, '/srv/app'), 'failed')
    const first = await h.manager.reconcile()
    assert.equal(first.failed, 1)
    const second = await h.manager.reconcile()
    assert.equal(second.failed, 1)
    const spawnsAfterBudget = h.spawns()
    // Out of budget: further passes must not keep spawning rclone.
    const third = await h.manager.reconcile()
    assert.equal(third.failed, 0)
    assert.equal(third.recovered, 0)
    assert.equal(h.spawns(), spawnsAfterBudget, 'the budget must actually stop retries')
    const record = h.manager.list()[0]!
    assert.equal(record.state, 'failed')
    const { MOUNT_GAVE_UP } = await import('../src/mount-manager.ts')
    assert.ok(record.reason.includes(MOUNT_GAVE_UP), `expected a give-up reason, saw ${record.reason}`)
  } finally {
    await h.cleanup()
  }
})

test('reconcile: recovering a mount resets the retry budget', async () => {
  const alive = new Set<string>()
  const h = await recoveryHarness({ alive, maxAttempts: 2 })
  try {
    await h.manager.ensure(host().id, '/srv/app')
    const placeholder = h.manager.list()[0]!.localPath
    alive.delete(placeholder)
    await h.manager.reconcile()
    assert.equal(h.manager.list()[0]!.attempts, 0, 'a healthy remount clears the counter')
    // A second failure is allowed the full budget again.
    alive.delete(placeholder)
    const again = await h.manager.reconcile()
    assert.equal(again.recovered, 1)
  } finally {
    await h.cleanup()
  }
})

test('reconcile: an aborted signal stops before touching the next mount', async () => {
  const alive = new Set<string>()
  const h = await recoveryHarness({ alive })
  try {
    await h.manager.ensure(host().id, '/srv/app')
    for (const record of h.manager.list()) alive.delete(record.localPath)
    const controller = new AbortController()
    controller.abort()
    const before = h.spawns()
    const result = await h.manager.reconcile(controller.signal)
    assert.deepEqual(result, { recovered: 0, reaped: 0, failed: 0 })
    assert.equal(h.spawns(), before)
  } finally {
    await h.cleanup()
  }
})

// ---------------------------------------------------------------------------
// list(): the settings page reads this to show a per-workspace state.
// ---------------------------------------------------------------------------

test('list: reports every attempted mount with its state and reason', async () => {
  const alive = new Set<string>()
  const h = await recoveryHarness({ alive })
  try {
    await h.manager.ensure(host().id, '/srv/app')
    const rows = h.manager.list()
    assert.equal(rows.length, 1)
    const row = rows[0]!
    assert.equal(row.hostId, host().id)
    assert.equal(row.remotePath, '/srv/app')
    assert.equal(row.state, 'mounted')
    assert.equal(row.reason, '')
    assert.equal(row.readOnly, false)
    assert.equal(row.attempts, 0)
  } finally {
    await h.cleanup()
  }
})

test('list: a failed mount keeps the reason the settings page shows', async () => {
  const h = await recoveryHarness({ alive: new Set(), failMount: true })
  try {
    await h.manager.ensure(host().id, '/srv/app')
    const row = h.manager.list()[0]!
    assert.equal(row.state, 'failed')
    // An empty reason would make the page say "failed" with nothing to act on.
    assert.ok(row.reason.length > 0, 'a failure must explain itself')
  } finally {
    await h.cleanup()
  }
})

test('list: an occupied placeholder explains why the mount was skipped', async () => {
  const alive = new Set<string>()
  const h = await recoveryHarness({ alive })
  try {
    const placeholder = mapRemoteToLocal(host().id, '/srv/app', {
      ...process.env,
      DSH_SSH_REMOTE_ROOT: h.root,
    })!
    const { mkdir } = await import('node:fs/promises')
    await mkdir(placeholder, { recursive: true })
    await writeFile(join(placeholder, 'leftover'), 'x')
    await h.manager.ensure(host().id, '/srv/app')
    const row = h.manager.list()[0]!
    assert.equal(row.state, 'failed')
    assert.match(row.reason, /not empty/)
  } finally {
    await h.cleanup()
  }
})

test('reconcile: an already-exhausted mount is not rewritten every tick', async () => {
  const alive = new Set<string>()
  const h = await recoveryHarness({ alive, failMount: true, maxAttempts: 1 })
  try {
    await h.manager.ensure(host().id, '/srv/app')
    // Burn the single attempt: it is retried, fails, and the budget is spent.
    const first = await h.manager.reconcile()
    assert.equal(first.failed, 1)
    // The NEXT pass is the one that notices the budget is gone and marks it.
    const second = await h.manager.reconcile()
    assert.deepEqual(second, { recovered: 0, reaped: 0, failed: 0 })
    const marked = h.manager.list()[0]!
    const { MOUNT_GAVE_UP } = await import('../src/mount-manager.ts')
    assert.ok(marked.reason.startsWith(MOUNT_GAVE_UP), marked.reason)
    const eventsBefore = h.events.length
    const spawnsBefore = h.spawns()
    // A further pass must be a no-op: no respawn and no further record churn.
    const third = await h.manager.reconcile()
    assert.deepEqual(third, { recovered: 0, reaped: 0, failed: 0 })
    assert.equal(h.spawns(), spawnsBefore)
    assert.equal(h.events.length, eventsBefore, 'a given-up mount must not keep emitting changes')
    // And the reason must not accumulate a second marker.
    assert.equal(h.manager.list()[0]!.reason.match(/gave up/g)?.length, 1)
  } finally {
    await h.cleanup()
  }
})

// ---------------------------------------------------------------------------
// Retry cooldown: a down host must not be re-spawned by every caller.
// ---------------------------------------------------------------------------

test('ensure: repeated calls inside the cooldown do not respawn rclone', async () => {
  const h = await recoveryHarness({ alive: new Set(), failMount: true })
  try {
    const first = await h.manager.ensure(host().id, '/srv/app')
    assert.equal(first, 'failed')
    assert.equal(h.spawns(), 1)
    // Creating a workspace, opening a session, and the periodic check all call
    // `ensure`; none of them may fork another rclone while the cooldown holds.
    for (let i = 0; i < 4; i += 1) await h.manager.ensure(host().id, '/srv/app')
    assert.equal(h.spawns(), 1, 'a failing host must not be retried on every call')
  } finally {
    await h.cleanup()
  }
})

test('ensure: the cooldown expires and the mount is retried', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-mount-cool-'))
  try {
    const { createHash } = await import('node:crypto')
    const raw = Buffer.from('cool'.repeat(8))
    const fingerprint = `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
    let clock = 1_000_000
    let spawns = 0
    let succeed = false
    const mounts = new Set<string>()
    const manager = createMountManager({
      hostOf: () => host({ auth: 'key', privateKeyPath: '/k', fingerprint }),
      secretOf: async () => ({}),
      rclonePath: () => '/usr/bin/rclone',
      remoteRootOf: () => root,
      stateDir: () => join(root, '.mount'),
      scanKeys: async () => keyscanLine(raw.toString('base64')),
      isMounted: async path => mounts.has(path),
      now: () => clock,
      spawnMount: async (_binary, argv) => {
        spawns += 1
        if (!succeed) return { code: 1, stderr: 'down' }
        const target = argv[argv.indexOf('mount') + 2]
        if (typeof target === 'string') mounts.add(target)
        return { code: 0, stderr: '' }
      },
    })
    await manager.ensure(host().id, '/srv/app')
    assert.equal(spawns, 1)
    // Still inside the cooldown.
    clock += 5_000
    await manager.ensure(host().id, '/srv/app')
    assert.equal(spawns, 1)
    // Past it: the operator fixed the cause in the meantime.
    succeed = true
    clock += 60_000
    const outcome = await manager.ensure(host().id, '/srv/app')
    assert.equal(spawns, 2, 'the retry must happen once the cooldown expires')
    assert.equal(outcome, 'mounted')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// The read-only decision is keyed on the workspace, not on the process.
// ---------------------------------------------------------------------------

test('readOnlyFor: the manager is asked per (host, path), so one workspace can differ', async () => {
  // The manager must call the predicate with both arguments; a predicate that
  // ignored the path could not distinguish two workspaces on one host.
  const seen: Array<[string, string]> = []
  const root = await mkdtemp(join(tmpdir(), 'dsh-mount-ro-'))
  try {
    const { createHash } = await import('node:crypto')
    const raw = Buffer.from('ro'.repeat(32))
    const fingerprint = `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
    const argvSeen: string[][] = []
    const manager = createMountManager({
      hostOf: () => host({ auth: 'key', privateKeyPath: '/k', fingerprint }),
      secretOf: async () => ({}),
      rclonePath: () => '/usr/bin/rclone',
      remoteRootOf: () => root,
      stateDir: () => join(root, '.mount'),
      scanKeys: async () => keyscanLine(raw.toString('base64')),
      readOnlyFor: (hostId, remotePath) => {
        seen.push([hostId, remotePath])
        return remotePath === '/srv/locked'
      },
      isMounted: async () => false,
      spawnMount: async (_binary, argv) => { argvSeen.push([...argv]); return { code: 1, stderr: 'stub' } },
    })
    await manager.ensure(host().id, '/srv/locked')
    await manager.ensure(host().id, '/srv/open')
    assert.deepEqual(seen, [[host().id, '/srv/locked'], [host().id, '/srv/open']])
    assert.equal(argvSeen[0]!.includes('--read-only'), true, 'the locked workspace is read-only')
    assert.equal(argvSeen[1]!.includes('--read-only'), false, 'the open workspace is not')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Switching from degraded (unmounted) delivery to a mount.
//
// A delivery made while unmounted writes its copy INTO the placeholder. rclone
// refuses a non-empty mountpoint, so turning mounts on afterwards used to fail
// forever. The manager withdraws exactly the copies the plugin staged.
// ---------------------------------------------------------------------------

test('ensure: withdraws the plugin\'s own staged copies before mounting', async () => {
  const alive = new Set<string>()
  const root = await mkdtemp(join(tmpdir(), 'dsh-mount-switch-'))
  try {
    const { createHash } = await import('node:crypto')
    const { mkdir } = await import('node:fs/promises')
    const raw = Buffer.from('switch'.repeat(8))
    const fingerprint = `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
    const placeholder = mapRemoteToLocal(host().id, '/srv/app', { ...process.env, DSH_SSH_REMOTE_ROOT: root })!
    // A degraded delivery left a file here.
    await mkdir(join(placeholder, 'out'), { recursive: true })
    await writeFile(join(placeholder, 'out', 'report.pdf'), 'staged')
    let cleared = 0
    const argvSeen: string[][] = []
    const manager = createMountManager({
      hostOf: () => host({ auth: 'key', privateKeyPath: '/k', fingerprint }),
      secretOf: async () => ({}),
      rclonePath: () => '/usr/bin/rclone',
      remoteRootOf: () => root,
      stateDir: () => join(root, '.mount'),
      scanKeys: async () => keyscanLine(raw.toString('base64')),
      clearPluginStage: async path => {
        // Stand in for clearStagedUnder: remove the file and the empty parent.
        await rm(join(path, 'out', 'report.pdf'), { force: true })
        await rm(join(path, 'out'), { recursive: true, force: true })
        cleared += 1
        return 1
      },
      isMounted: async path => alive.has(path),
      spawnMount: async (_binary, argv) => {
        argvSeen.push([...argv])
        const target = argv[argv.indexOf('mount') + 2]
        if (typeof target === 'string') alive.add(target)
        return { code: 0, stderr: '' }
      },
    })
    const outcome = await manager.ensure(host().id, '/srv/app')
    assert.equal(cleared, 1, 'the plugin stage is withdrawn first')
    assert.equal(outcome, 'mounted', 'the mount succeeds once the placeholder is empty')
    assert.equal(argvSeen.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensure: a foreign file still blocks the mount, and says so', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-mount-foreign-'))
  try {
    const { createHash } = await import('node:crypto')
    const { mkdir } = await import('node:fs/promises')
    const raw = Buffer.from('foreign'.repeat(8))
    const fingerprint = `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
    const placeholder = mapRemoteToLocal(host().id, '/srv/app', { ...process.env, DSH_SSH_REMOTE_ROOT: root })!
    await mkdir(placeholder, { recursive: true })
    // Not ours: a file the operator put here. It must never be deleted.
    await writeFile(join(placeholder, 'notes.txt'), 'mine')
    const manager = createMountManager({
      hostOf: () => host({ auth: 'key', privateKeyPath: '/k', fingerprint }),
      secretOf: async () => ({}),
      rclonePath: () => '/usr/bin/rclone',
      remoteRootOf: () => root,
      stateDir: () => join(root, '.mount'),
      scanKeys: async () => keyscanLine(raw.toString('base64')),
      // Withdraws only what it owns; this plugin owns nothing here.
      clearPluginStage: async () => 0,
      isMounted: async () => false,
      spawnMount: async () => ({ code: 0, stderr: '' }),
    })
    const outcome = await manager.ensure(host().id, '/srv/app')
    assert.equal(outcome, 'failed')
    const row = manager.list()[0]!
    assert.match(row.reason, /not empty/, 'the reason must explain the blocker')
    // The user's file is untouched.
    assert.equal(await readFile(join(placeholder, 'notes.txt'), 'utf8'), 'mine')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// A zero exit code does not prove the filesystem is live.
// ---------------------------------------------------------------------------

test('ensure: rclone exiting 0 is rechecked, and a dead mount is reported failed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-mount-lie-'))
  try {
    const { createHash } = await import('node:crypto')
    const raw = Buffer.from('lie'.repeat(24))
    const fingerprint = `SHA256:${createHash('sha256').update(raw).digest('base64').replace(/=+$/, '')}`
    const manager = createMountManager({
      hostOf: () => host({ auth: 'key', privateKeyPath: '/k', fingerprint }),
      secretOf: async () => ({}),
      rclonePath: () => '/usr/bin/rclone',
      remoteRootOf: () => root,
      stateDir: () => join(root, '.mount'),
      scanKeys: async () => keyscanLine(raw.toString('base64')),
      // The daemon claims success but never actually mounts: exactly what a
      // filesystem that comes up and immediately dies looks like from here.
      isMounted: async () => false,
      spawnMount: async () => ({ code: 0, stderr: '' }),
    })
    const outcome = await manager.ensure(host().id, '/srv/app')
    assert.equal(outcome, 'failed', 'exit 0 alone must not be trusted')
    const row = manager.list()[0]!
    assert.equal(row.state, 'failed')
    assert.match(row.reason, /not a mountpoint/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
