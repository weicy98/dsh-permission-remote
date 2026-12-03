import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { deflateRawSync } from 'node:zlib'

import {
  binaryFromArchive,
  binaryMatchesPlatform,
  cacheRcloneBinary,
  checksumForArchive,
  compareRcloneVersion,
  fetchRcloneBinary,
  rcloneCachePath,
  rcloneChecksumUrl,
  rclonePlatformOf,
  rcloneVersionFromDocument,
  rcloneVersionedArchiveUrl,
  rcloneVersionSupported,
  RCLONE_MIN_VERSION,
  readZip,
} from '../src/rclone-fetch.ts'

/**
 * Build one ZIP archive from `[name, bytes, method]` triples.
 *
 * Windows 写 zip 的工具很多，但测试只需要最小子集：这个 helper 只产出
 * local file headers + stored / deflate 数据，正好是 `readZip` 支持的形状。
 */
function buildZip(entries: ReadonlyArray<{ name: string, data: Buffer, deflate?: boolean }>): Buffer {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8')
    const raw = entry.deflate === true ? deflateRawSync(entry.data) : entry.data
    const method = entry.deflate === true ? 8 : 0
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(0, 6)
    header.writeUInt16LE(method, 8)
    header.writeUInt32LE(raw.length, 18)
    header.writeUInt32LE(entry.data.length, 22)
    header.writeUInt16LE(nameBytes.length, 26)
    header.writeUInt16LE(0, 28)
    chunks.push(header, nameBytes, raw)
  }
  return Buffer.concat(chunks)
}

/** Leading bytes of a Linux ELF header, enough for `binaryMatchesPlatform`. */
const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00])

// ---------------------------------------------------------------------------
// Platform mapping
// ---------------------------------------------------------------------------

test('rclonePlatformOf: linux and darwin, x64 and arm64', () => {
  assert.equal(rclonePlatformOf('linux', 'x64'), 'linux-amd64')
  assert.equal(rclonePlatformOf('linux', 'arm64'), 'linux-arm64')
  assert.equal(rclonePlatformOf('darwin', 'x64'), 'darwin-amd64')
  assert.equal(rclonePlatformOf('darwin', 'arm64'), 'darwin-arm64')
})

test('rclonePlatformOf: unsupported hosts report null instead of guessing', () => {
  // Windows has no /dev/fuse, so there is no mount to make and no binary to fetch.
  assert.equal(rclonePlatformOf('win32', 'x64'), null)
  assert.equal(rclonePlatformOf('linux', 'riscv64'), null)
  assert.equal(rclonePlatformOf('freebsd', 'x64'), null)
})

// ---------------------------------------------------------------------------
// URLs: the archive must be addressed by version, because only versioned
// directories carry a SHA256SUMS.
// ---------------------------------------------------------------------------

test('rcloneVersionedArchiveUrl: names the exact release file', () => {
  assert.equal(
    rcloneVersionedArchiveUrl('linux-amd64', 'v1.76.0'),
    'https://downloads.rclone.org/v1.76.0/rclone-v1.76.0-linux-amd64.zip',
  )
})

test('rcloneChecksumUrl: the digest lives beside the archives, per release', () => {
  assert.equal(rcloneChecksumUrl('v1.76.0'), 'https://downloads.rclone.org/v1.76.0/SHA256SUMS')
})

test('the fetch path is versioned, because only a versioned directory has digests', () => {
  // `rclone-current-<platform>.zip` sits at the site root and has NO checksum
  // sibling, so it can never be the verified fetch path.
  const versioned = rcloneVersionedArchiveUrl('linux-amd64', 'v1.76.0')
  assert.match(versioned, /\/v1\.76\.0\//)
  assert.equal(rcloneChecksumUrl('v1.76.0'), 'https://downloads.rclone.org/v1.76.0/SHA256SUMS')
  // The two must address the same release directory.
  const dir = (url: string) => url.slice(0, url.lastIndexOf('/'))
  assert.equal(dir(versioned), dir(rcloneChecksumUrl('v1.76.0')))
})

// ---------------------------------------------------------------------------
// version.txt parsing
// ---------------------------------------------------------------------------

test('rcloneVersionFromDocument: reads the release name', () => {
  assert.equal(rcloneVersionFromDocument('rclone v1.76.0'), 'v1.76.0')
  assert.equal(rcloneVersionFromDocument('rclone v1.76.0\n'), 'v1.76.0')
})

test('rcloneVersionFromDocument: refuses a document with no release', () => {
  assert.equal(rcloneVersionFromDocument(''), null)
  assert.equal(rcloneVersionFromDocument('<html>404</html>'), null)
  assert.equal(rcloneVersionFromDocument('rclone v1.76'), null)
})

// ---------------------------------------------------------------------------
// SHA256SUMS selection: the document holds every platform's digest.
// ---------------------------------------------------------------------------

const SUMS = [
  'b00f00b3266c3764413afe599d3ec316f6f43b3e0ea8a0bc1d186d2133e46df7  rclone-v1.76.0-linux-amd64.zip',
  '1111111111111111111111111111111111111111111111111111111111111111  rclone-v1.76.0-linux-arm64.zip',
].join('\n')

test('checksumForArchive: selects the line for this archive only', () => {
  assert.equal(
    checksumForArchive(SUMS, 'rclone-v1.76.0-linux-amd64.zip'),
    'b00f00b3266c3764413afe599d3ec316f6f43b3e0ea8a0bc1d186d2133e46df7',
  )
  assert.equal(
    checksumForArchive(SUMS, 'rclone-v1.76.0-linux-arm64.zip'),
    '1111111111111111111111111111111111111111111111111111111111111111',
  )
})

test('checksumForArchive: a missing archive is null, never the first line', () => {
  // Taking the first digest would verify the archive against another platform.
  assert.equal(checksumForArchive(SUMS, 'rclone-v1.76.0-darwin-arm64.zip'), null)
  assert.equal(checksumForArchive('', 'rclone-v1.76.0-linux-amd64.zip'), null)
})

test('checksumForArchive: tolerates the binary-transfer name marker', () => {
  const marked = 'a'.repeat(64) + ' *rclone-v1.76.0-linux-amd64.zip'
  assert.equal(checksumForArchive(marked, 'rclone-v1.76.0-linux-amd64.zip'), 'a'.repeat(64))
})

test('checksumForArchive: a malformed digest is refused, not coerced', () => {
  assert.equal(checksumForArchive('nothex  rclone-v1.76.0-linux-amd64.zip', 'rclone-v1.76.0-linux-amd64.zip'), null)
})

// ---------------------------------------------------------------------------
// ZIP reading
// ---------------------------------------------------------------------------

test('readZip: stored and deflated entries both round-trip', () => {
  const zip = buildZip([
    { name: 'rclone-v1.76.0-linux-amd64/rclone', data: Buffer.concat([ELF, Buffer.alloc(64, 7)]) },
    { name: 'rclone-v1.76.0-linux-amd64/README.txt', data: Buffer.from('hello '.repeat(50)), deflate: true },
  ])
  const entries = readZip(zip)
  assert.equal(entries.length, 2)
  assert.equal(entries[0]?.name, 'rclone-v1.76.0-linux-amd64/rclone')
  assert.equal(entries[0]?.data.length, 72)
  assert.equal(entries[1]?.data.toString('utf8'), 'hello '.repeat(50))
})

test('readZip: stops cleanly at a truncated archive', () => {
  const zip = buildZip([{ name: 'a/rclone', data: ELF }])
  const entries = readZip(zip.subarray(0, zip.length - 4))
  // A partial entry is dropped rather than returned short.
  assert.equal(entries.length, 0)
})

test('readZip: a non-archive yields no entries', () => {
  assert.deepEqual(readZip(Buffer.from('not a zip file at all')), [])
})

test('binaryFromArchive: finds the executable under a versioned directory', () => {
  const binary = Buffer.concat([ELF, Buffer.alloc(32, 1)])
  const zip = buildZip([
    { name: 'rclone-v1.76.0-linux-amd64/docs/content/', data: Buffer.alloc(0) },
    { name: 'rclone-v1.76.0-linux-amd64/rclone', data: binary },
  ])
  assert.deepEqual(binaryFromArchive(zip), binary)
})

test('binaryFromArchive: ignores a same-named directory entry', () => {
  const zip = buildZip([
    { name: 'rclone-v1.76.0-linux-amd64/rclone/', data: Buffer.alloc(0) },
    { name: 'rclone-v1.76.0-linux-amd64/man/rclone.1', data: Buffer.from('manpage') },
  ])
  assert.equal(binaryFromArchive(zip), null)
})

test('binaryMatchesPlatform: an ELF is accepted for linux only', () => {
  assert.equal(binaryMatchesPlatform(ELF, 'linux-amd64'), true)
  assert.equal(binaryMatchesPlatform(ELF, 'darwin-arm64'), false)
  assert.equal(binaryMatchesPlatform(Buffer.from('MZ'), 'linux-amd64'), false)
})

test('binaryMatchesPlatform: Mach-O magics are accepted for darwin', () => {
  for (const magic of [[0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe]]) {
    const bytes = Buffer.from([...magic, 0, 0, 0, 0])
    assert.equal(binaryMatchesPlatform(bytes, 'darwin-arm64'), true, `magic ${magic.join(',')}`)
  }
})

// ---------------------------------------------------------------------------
// Version floor
// ---------------------------------------------------------------------------

test('compareRcloneVersion: numeric segments, v-prefix optional', () => {
  assert.ok(compareRcloneVersion('v1.76.0', '1.76.0') === 0)
  assert.ok(compareRcloneVersion('1.60.0', '1.59.9') > 0)
  assert.ok(compareRcloneVersion('1.9.0', '1.60.0') < 0, '1.9 must sort below 1.60, not above it by string order')
})

test('rcloneVersionSupported: enforces the documented floor', () => {
  assert.equal(rcloneVersionSupported(RCLONE_MIN_VERSION), true)
  assert.equal(rcloneVersionSupported('v1.76.0'), true)
  assert.equal(rcloneVersionSupported('1.59.0'), false)
  assert.equal(rcloneVersionSupported(''), false)
  assert.equal(rcloneVersionSupported('rclone'), false)
})

// ---------------------------------------------------------------------------
// Cache layout
// ---------------------------------------------------------------------------

test('rcloneCachePath: under the harness cache root, per platform', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-cache-'))
  try {
    const env = { ...process.env, DSH_HOME: home }
    const path = rcloneCachePath('linux-amd64', env)
    assert.ok(path.startsWith(home), `expected ${path} under ${home}`)
    assert.ok(path.endsWith(join('rclone', 'linux-amd64', 'rclone')), path)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('cacheRcloneBinary: writes an executable at the documented path', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-cache-'))
  try {
    const env = { ...process.env, DSH_HOME: home }
    const binary = Buffer.concat([ELF, Buffer.alloc(128, 3)])
    const written = await cacheRcloneBinary('linux-amd64', binary, env)
    assert.equal(written, rcloneCachePath('linux-amd64', env))
    assert.deepEqual(await readFile(written), binary)
    const info = await stat(written)
    assert.ok((info.mode & 0o111) !== 0, 'binary must be executable')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// End-to-end fetch against an injected fetch: no network in the test suite.
// ---------------------------------------------------------------------------

/** A `fetch` stand-in that answers the three URLs `fetchRcloneBinary` asks for. */
function fakeFetch(files: Record<string, Buffer | number>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const entry = files[url]
    if (entry === undefined) return new Response('missing', { status: 404 })
    if (typeof entry === 'number') return new Response('err', { status: entry })
    // Copy into a fresh ArrayBuffer: a Buffer view is not a BodyInit per the DOM types.
    const body = new Uint8Array(entry).buffer
    return new Response(body, { status: 200, headers: { 'content-length': String(entry.length) } })
  }) as typeof fetch
}

test('fetchRcloneBinary: verifies, unpacks, and caches in one pass', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-fetch-'))
  try {
    const binary = Buffer.concat([ELF, Buffer.alloc(256, 9)])
    const archive = buildZip([{ name: 'rclone-v1.76.0-linux-amd64/rclone', data: binary }])
    const { createHash } = await import('node:crypto')
    const digest = createHash('sha256').update(archive).digest('hex')
    const fetchImpl = fakeFetch({
      'https://downloads.rclone.org/version.txt': Buffer.from('rclone v1.76.0\n'),
      'https://downloads.rclone.org/v1.76.0/SHA256SUMS': Buffer.from(`${digest}  rclone-v1.76.0-linux-amd64.zip\n`),
      'https://downloads.rclone.org/v1.76.0/rclone-v1.76.0-linux-amd64.zip': archive,
    })
    const env = { ...process.env, DSH_HOME: home }
    const result = await fetchRcloneBinary({ fetchImpl, env, platform: 'linux-amd64' })
    assert.equal(result.platform, 'linux-amd64')
    assert.equal(result.verified, true)
    assert.deepEqual(await readFile(result.path), binary)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('fetchRcloneBinary: a digest mismatch refuses the install', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-fetch-'))
  try {
    const archive = buildZip([{ name: 'rclone-v1.76.0-linux-amd64/rclone', data: Buffer.concat([ELF]) }])
    const fetchImpl = fakeFetch({
      'https://downloads.rclone.org/version.txt': Buffer.from('rclone v1.76.0\n'),
      'https://downloads.rclone.org/v1.76.0/SHA256SUMS': Buffer.from(`${'0'.repeat(64)}  rclone-v1.76.0-linux-amd64.zip\n`),
      'https://downloads.rclone.org/v1.76.0/rclone-v1.76.0-linux-amd64.zip': archive,
    })
    const env = { ...process.env, DSH_HOME: home }
    await assert.rejects(
      () => fetchRcloneBinary({ fetchImpl, env, platform: 'linux-amd64' }),
      /does not match its published sha256/,
    )
    // Nothing may be cached from a refused install.
    await assert.rejects(() => stat(rcloneCachePath('linux-amd64', env)))
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('fetchRcloneBinary: an unreadable digest document refuses, never warns', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-fetch-'))
  try {
    const fetchImpl = fakeFetch({
      'https://downloads.rclone.org/version.txt': Buffer.from('rclone v1.76.0\n'),
      'https://downloads.rclone.org/v1.76.0/SHA256SUMS': 404,
    })
    const env = { ...process.env, DSH_HOME: home }
    await assert.rejects(
      () => fetchRcloneBinary({ fetchImpl, env, platform: 'linux-amd64' }),
      /answered 404/,
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('fetchRcloneBinary: an archive with no executable is refused', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-fetch-'))
  try {
    const archive = buildZip([{ name: 'rclone-v1.76.0-linux-amd64/README.txt', data: Buffer.from('docs') }])
    const { createHash } = await import('node:crypto')
    const digest = createHash('sha256').update(archive).digest('hex')
    const fetchImpl = fakeFetch({
      'https://downloads.rclone.org/version.txt': Buffer.from('rclone v1.76.0\n'),
      'https://downloads.rclone.org/v1.76.0/SHA256SUMS': Buffer.from(`${digest}  rclone-v1.76.0-linux-amd64.zip\n`),
      'https://downloads.rclone.org/v1.76.0/rclone-v1.76.0-linux-amd64.zip': archive,
    })
    const env = { ...process.env, DSH_HOME: home }
    await assert.rejects(
      () => fetchRcloneBinary({ fetchImpl, env, platform: 'linux-amd64' }),
      /contains no rclone executable/,
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('fetchRcloneBinary: an unparseable release document fails without downloading', async () => {
  // The only way to prove "no archive was fetched" is to count the requests.
  const asked: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    asked.push(url)
    // version.txt exists but names no release, so the archive must never be
    // requested — an unverifiable binary is not installed.
    return new Response('<html>maintenance</html>', { status: 200 })
  }) as unknown as typeof fetch
  await assert.rejects(() => fetchRcloneBinary({ fetchImpl }), /did not name a release/)
  assert.equal(asked.length, 1, `only version.txt may be fetched, saw ${asked.join(', ')}`)
  assert.match(asked[0]!, /version\.txt$/)
})

// ---------------------------------------------------------------------------
// Host probes: what the settings page shows before a mount is possible.
// ---------------------------------------------------------------------------

test('rcloneCandidates: override first, then the cache, then the legacy helper dir', async () => {
  const { rcloneCandidates, MOUNT_MANUAL_INSTALL } = await import('../src/index.ts')
  const previous = process.env.DSH_RCLONE
  try {
    process.env.DSH_RCLONE = '/custom/rclone'
    const withOverride = rcloneCandidates('linux-amd64')
    assert.equal(withOverride[0], '/custom/rclone')
    assert.ok(withOverride[1]?.endsWith(join('rclone', 'linux-amd64', 'rclone')), String(withOverride[1]))
    assert.ok(withOverride.some(candidate => candidate.includes('remote-mount')), 'legacy helper dir stays readable')

    delete process.env.DSH_RCLONE
    const plain = rcloneCandidates('linux-amd64')
    assert.ok(!plain.includes('/custom/rclone'))
    assert.equal(plain.length, 2)

    // An unsupported host has no platform-specific candidate, only the legacy one.
    const unsupported = rcloneCandidates(null)
    assert.equal(unsupported.length, 1)
    assert.ok(unsupported[0]!.includes('remote-mount'))
    // The guidance list is what the UI renders when install is needed.
    assert.ok(MOUNT_MANUAL_INSTALL.length >= 4)
    assert.ok(MOUNT_MANUAL_INSTALL.some(hint => hint.command.includes('rclone')))
  } finally {
    if (previous === undefined) delete process.env.DSH_RCLONE
    else process.env.DSH_RCLONE = previous
  }
})

test('readRcloneVersion: a missing binary reports empty, never throws', async () => {
  const { readRcloneVersion } = await import('../src/index.ts')
  assert.equal(await readRcloneVersion('/nonexistent/rclone-does-not-exist'), '')
})

test('probeRclone: an unsupported host explains why and offers manual steps', async () => {
  const { probeRclone } = await import('../src/index.ts')
  const report = await probeRclone(null)
  assert.equal(report.ok, false)
  assert.equal(report.reason, 'unsupported-host')
  assert.ok(report.message.length > 0)
  assert.ok(report.manual.length > 0, 'an unsupported host still needs copyable advice')
})

test('probeFuse: reports the device and the unmount helper it actually finds', async () => {
  const { probeFuse } = await import('../src/index.ts')
  const report = probeFuse()
  // This suite runs on the host that mounts, so assert the shape, not a mood.
  assert.equal(typeof report.ok, 'boolean')
  assert.equal(typeof report.devicePresent, 'boolean')
  if (report.ok) {
    assert.equal(report.devicePresent, true)
    assert.ok(report.unmountTool.length > 0)
    assert.equal(report.reason, '')
    assert.equal(report.message, '')
  } else {
    assert.ok(['no-device', 'no-unmount-tool'].includes(report.reason))
    assert.ok(report.message.length > 0)
    if (!report.devicePresent) assert.equal(report.reason, 'no-device')
    else assert.equal(report.reason, 'no-unmount-tool')
  }
})

// ---------------------------------------------------------------------------
// Offline install: a binary the operator already has on this machine.
// ---------------------------------------------------------------------------

test('installRcloneFromFile: validates, copies into the cache, and says it is unverified', async () => {
  const { installRcloneFromFile } = await import('../src/rclone-fetch.ts')
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-local-'))
  const src = join(home, 'downloaded-rclone')
  try {
    const binary = Buffer.concat([ELF, Buffer.alloc(64, 4)])
    await writeFile(src, binary)
    const env = { ...process.env, DSH_HOME: home }
    const result = await installRcloneFromFile(src, { env, platform: 'linux-amd64' })
    assert.equal(result.platform, 'linux-amd64')
    assert.equal(result.verified, false, 'a local file has no published digest and must say so')
    assert.equal(result.path, rcloneCachePath('linux-amd64', env))
    assert.deepEqual(await readFile(result.path), binary)
    const info = await stat(result.path)
    assert.ok((info.mode & 0o111) !== 0, 'the installed binary must be executable')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('installRcloneFromFile: refuses a file that is not an executable for this platform', async () => {
  const { installRcloneFromFile } = await import('../src/rclone-fetch.ts')
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-local-'))
  const src = join(home, 'not-a-binary')
  try {
    await writeFile(src, 'just some text\n')
    const env = { ...process.env, DSH_HOME: home }
    await assert.rejects(
      () => installRcloneFromFile(src, { env, platform: 'linux-amd64' }),
      /does not look like a linux-amd64 executable/,
    )
    // Nothing may be cached from a rejected file.
    await assert.rejects(() => stat(rcloneCachePath('linux-amd64', env)))
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('installRcloneFromFile: refuses an empty file and a relative path', async () => {
  const { installRcloneFromFile } = await import('../src/rclone-fetch.ts')
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-local-'))
  try {
    const empty = join(home, 'empty')
    await writeFile(empty, '')
    const env = { ...process.env, DSH_HOME: home }
    await assert.rejects(() => installRcloneFromFile(empty, { env, platform: 'linux-amd64' }), /is empty/)
    await assert.rejects(() => installRcloneFromFile('rclone', { env, platform: 'linux-amd64' }), /must be absolute/)
    await assert.rejects(() => installRcloneFromFile('', { env, platform: 'linux-amd64' }), /path to an rclone executable is required/)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('installRcloneFromFile: a missing file reports the path it could not read', async () => {
  const { installRcloneFromFile } = await import('../src/rclone-fetch.ts')
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-local-'))
  try {
    const env = { ...process.env, DSH_HOME: home }
    await assert.rejects(
      () => installRcloneFromFile(join(home, 'nope'), { env, platform: 'linux-amd64' }),
      /cannot read .*nope/,
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Installing from a local path
// ---------------------------------------------------------------------------

test('installRcloneFromFile: rejects a directory and an oversized file before reading it', async () => {
  const { installRcloneFromFile } = await import('../src/rclone-fetch.ts')
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-local-'))
  try {
    const env = { ...process.env, DSH_HOME: home }
    const dir = join(home, 'adir')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(dir, { recursive: true })
    await assert.rejects(
      () => installRcloneFromFile(dir, { platform: 'linux-amd64', env }),
      /not a regular file/,
    )

    // A 300 MiB file must be refused from its size alone: reading it first would
    // exhaust memory before the platform check ever ran.
    const big = join(home, 'big')
    const handle = await (await import('node:fs/promises')).open(big, 'w')
    await handle.truncate(300 * 1024 * 1024)
    await handle.close()
    await assert.rejects(
      () => installRcloneFromFile(big, { platform: 'linux-amd64', env }),
      /byte limit/,
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('installRcloneFromFile: refuses a file that is not this platform executable', async () => {
  const { installRcloneFromFile } = await import('../src/rclone-fetch.ts')
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-local-'))
  try {
    const env = { ...process.env, DSH_HOME: home }
    const text = join(home, 'not-a-binary')
    await writeFile(text, '#!/bin/sh\necho hi\n')
    await assert.rejects(
      () => installRcloneFromFile(text, { platform: 'linux-amd64', env }),
      /does not look like a linux-amd64 executable/,
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('installRcloneFromFile: a real ELF is cached and reported unverified', async () => {
  const { installRcloneFromFile, rcloneCachePath } = await import('../src/rclone-fetch.ts')
  const home = await mkdtemp(join(tmpdir(), 'dsh-rclone-local-'))
  try {
    const env = { ...process.env, DSH_HOME: home }
    const binary = join(home, 'rclone')
    await writeFile(binary, Buffer.concat([ELF, Buffer.alloc(256, 7)]))
    const result = await installRcloneFromFile(binary, { platform: 'linux-amd64', env })
    // `verified: false` is the contract: a local path has no published digest,
    // and the caller must not present it as a verified download.
    assert.equal(result.verified, false)
    assert.equal(result.path, rcloneCachePath('linux-amd64', env))
    assert.deepEqual(await readFile(result.path), Buffer.concat([ELF, Buffer.alloc(256, 7)]))
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('installRcloneFromFile: requires an absolute path', async () => {
  const { installRcloneFromFile } = await import('../src/rclone-fetch.ts')
  await assert.rejects(
    () => installRcloneFromFile('rclone', { platform: 'linux-amd64' }),
    /must be absolute/,
  )
  await assert.rejects(
    () => installRcloneFromFile('', { platform: 'linux-amd64' }),
    /required/,
  )
})
