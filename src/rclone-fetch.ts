/**
 * Fetch the rclone binary this machine needs to mount a remote workspace.
 *
 * rclone is a HOST-side dependency: the FUSE mount runs on the computer that
 * runs DSH, not on the SSH host. A clean install therefore has no rclone, and
 * `MountManager` would report `failed` forever. This module supplies the
 * explicit install path: download one release archive, verify it, unpack it,
 * cache it under the harness cache root.
 *
 * Downloads are explicit — nothing here runs during a probe or a plugin load.
 * The operator presses "install rclone" in Settings.
 *
 * **The download source is fixed.** Unlike `rg-fetch.ts`, which lets the
 * operator point at an npm mirror, a configurable URL here would turn a
 * settings field into an arbitrary-code-execution entry point: whatever is
 * downloaded gets executed as the mounting process. Only the release host is
 * used, and a checksum mismatch is a refusal rather than a warning.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { posix } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { dshCachePath, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

/** The only host a binary is fetched from. Not overridable on purpose. */
export const RCLONE_DOWNLOAD_HOST = 'https://downloads.rclone.org'

/**
 * The smallest rclone this plugin drives.
 *
 * `--daemon-wait` (used to know a mount came up) arrived in 1.57; `--sftp-pin-
 * host-key` and the `host_keys` option arrived in 1.56. 1.60 is the floor this
 * module enforces so neither feature is half available.
 */
export const RCLONE_MIN_VERSION = '1.60.0'

/** Release archives are ~32 MiB; anything far larger is not a release archive. */
const ARCHIVE_CAP = 128 * 1024 * 1024

/** Release metadata is a handful of bytes. */
const CHECKSUM_CAP = 1024 * 1024

/**
 * Largest rclone executable accepted from a local path.
 *
 * The released binary is ~85 MiB and the downloaded archive is capped at
 * {@link ARCHIVE_CAP}, so 256 MiB is generous for any build. Without a ceiling,
 * pointing the field at a large file copied the whole thing into memory and then
 * into the cache: one mis-click, two copies.
 */
const LOCAL_BINARY_CAP = 256 * 1024 * 1024

/**
 * Bounded waits. The archive is ~32 MiB and the release host can serve it at a
 * few hundred KB/s on a poor link, so ten minutes is the realistic ceiling;
 * text documents are small and get seconds. Both are per-request, and the
 * operator sees progress because the install runs from an explicit click.
 */
const CHECKSUM_TIMEOUT_MS = 20_000
const ARCHIVE_TIMEOUT_MS = 600_000

export type RclonePlatform = 'linux-amd64' | 'linux-arm64' | 'darwin-amd64' | 'darwin-arm64'

/** The release-archive platform for this host, or `null` when unsupported. */
export function rclonePlatformOf(platform: NodeJS.Platform, arch: string): RclonePlatform | null {
  if (platform !== 'linux' && platform !== 'darwin') return null
  if (arch !== 'x64' && arch !== 'arm64') return null
  const os = platform === 'darwin' ? 'darwin' : 'linux'
  const cpu = arch === 'x64' ? 'amd64' : 'arm64'
  return `${os}-${cpu}` as RclonePlatform
}

/** Every platform this module can fetch, in a stable order. */
export const RCLONE_PLATFORMS: readonly RclonePlatform[] = ['linux-amd64', 'linux-arm64', 'darwin-amd64', 'darwin-arm64']

/** `SHA256SUMS` for one release, next to its archives. */
export function rcloneChecksumUrl(version: string): string {
  return `${RCLONE_DOWNLOAD_HOST}/${version}/SHA256SUMS`
}

/** Release archive for one platform at one exact version. */
export function rcloneVersionedArchiveUrl(platform: RclonePlatform, version: string): string {
  return `${RCLONE_DOWNLOAD_HOST}/${version}/rclone-${version}-${platform}.zip`
}

/** The published release name (`v1.76.0`) from the site's `version.txt`. */
export function rcloneVersionFromDocument(document: string): string | null {
  // The file reads `rclone v1.76.0`.
  const match = /\bv(\d+\.\d+\.\d+)\b/.exec(document.trim())
  return match === null ? null : `v${match[1]}`
}

/**
 * Cache path for one platform's binary.
 *
 * `<DSH_HOME>/cache` is the harness cache root, the same place `rg` lands, so a
 * single cache directory holds every downloaded tool.
 */
export function rcloneCachePath(platform: RclonePlatform, env: NodeJS.ProcessEnv = process.env): string {
  const home = resolveDshHome(undefined, env)
  return dshCachePath({ dshHome: home }, 'rclone', platform, 'rclone')
}

/**
 * Store a fetched binary and make it executable.
 *
 * Atomic, so a mount starting at the same moment never execs a half-written
 * file, and a second install for the same platform cannot interleave.
 */
export async function cacheRcloneBinary(platform: RclonePlatform, binary: Buffer, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const target = rcloneCachePath(platform, env)
  await writeFileAtomic(target, binary, { mode: 0o755, dirMode: 0o700 })
  return target
}

/** One entry of a ZIP archive, already decompressed. */
export interface ZipEntry {
  readonly name: string
  readonly data: Buffer
}

/**
 * Read one ZIP archive.
 *
 * Deliberately minimal: stored and DEFLATE entries only, no ZIP64, no
 * encryption, no spanning. That covers what `rclone-current-*.zip` contains,
 * and writing the ~80 lines here keeps a new dependency (and its transitive
 * tree) out of a plugin that only ever unpacks this one archive.
 *
 * @returns the decompressed entries, in archive order.
 */
export function readZip(archive: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = []
  for (let cursor = 0; cursor + 30 <= archive.length;) {
    // Local file header: 0x04034b50, then a fixed 30-byte record.
    if (archive.readUInt32LE(cursor) !== 0x04034b50) break
    const flags = archive.readUInt16LE(cursor + 6)
    const method = archive.readUInt16LE(cursor + 8)
    const compressed = archive.readUInt32LE(cursor + 18)
    const nameLength = archive.readUInt16LE(cursor + 26)
    const extraLength = archive.readUInt16LE(cursor + 28)
    const nameStart = cursor + 30
    const dataStart = nameStart + nameLength + extraLength
    if (dataStart > archive.length) break
    const name = archive.toString('utf8', nameStart, nameStart + nameLength)
    // A streaming writer may defer the size to a trailing descriptor; nothing
    // this module accepts is written that way, so refuse instead of guessing.
    if ((flags & 0x0008) !== 0 && compressed === 0) break
    const dataEnd = dataStart + compressed
    if (dataEnd > archive.length) break
    const raw = archive.subarray(dataStart, dataEnd)
    let data: Buffer
    if (method === 0) data = Buffer.from(raw)
    else if (method === 8) {
      try {
        data = inflateRawSync(raw)
      } catch {
        break
      }
    } else break
    entries.push({ name: name.replace(/^\.\//, ''), data })
    cursor = dataEnd
    // Skip an optional data descriptor (signature 0x08074b50 or bare sizes).
    if ((flags & 0x0008) !== 0) {
      if (cursor + 4 <= archive.length && archive.readUInt32LE(cursor) === 0x08074b50) cursor += 16
      else cursor += 12
    }
  }
  return entries
}

/**
 * The rclone executable inside a release archive, or `null`.
 *
 * The archive nests the binary under a versioned directory, so the match is on
 * the basename rather than a fixed path.
 */
export function binaryFromArchive(archive: Buffer): Buffer | null {
  for (const entry of readZip(archive)) {
    if (entry.name.endsWith('/') || entry.name.length === 0) continue
    if (posix.basename(entry.name) !== 'rclone') continue
    if (entry.data.length === 0) continue
    return entry.data
  }
  return null
}

/** Leading bytes of a native executable, per platform family. */
const EXECUTABLE_MAGIC: Record<'linux' | 'darwin', readonly Buffer[]> = {
  linux: [Buffer.from([0x7f, 0x45, 0x4c, 0x46])],
  darwin: [
    Buffer.from([0xfe, 0xed, 0xfa, 0xce]),
    Buffer.from([0xce, 0xfa, 0xed, 0xfe]),
    Buffer.from([0xca, 0xfe, 0xba, 0xbe]),
    Buffer.from([0xbe, 0xba, 0xfe, 0xca]),
    Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
  ],
}

/** Whether the bytes look like an executable for that platform family. */
export function binaryMatchesPlatform(binary: Buffer, platform: RclonePlatform): boolean {
  const family = platform.startsWith('darwin') ? 'darwin' : 'linux'
  return EXECUTABLE_MAGIC[family].some(magic => binary.length >= magic.length && binary.subarray(0, magic.length).equals(magic))
}

/**
 * The digest of one archive from a `SHA256SUMS` document.
 *
 * The document is `<hex>  <file name>` per line. The line is selected by exact
 * file name: a document holds every platform's digest, so taking the first line
 * would verify the archive against the wrong platform.
 *
 * @returns the lowercase hex digest, or `null` when the archive has no line.
 */
export function checksumForArchive(document: string, fileName: string): string | null {
  for (const line of document.split('\n')) {
    const tokens = line.trim().split(/\s+/)
    if (tokens.length < 2) continue
    const [digest, name] = [tokens[0] ?? '', tokens[1] ?? '']
    // `*name` is the binary-transfer marker some tools emit.
    if (name.replace(/^\*/, '') !== fileName) continue
    if (!/^[0-9a-f]{64}$/i.test(digest)) return null
    return digest.toLowerCase()
  }
  return null
}

/** Compare an archive against its published digest in constant time. */
export function verifyArchive(archive: Buffer, expectedHex: string): void {
  const expected = Buffer.from(expectedHex, 'hex')
  const actual = createHash('sha256').update(archive).digest()
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new Error(`rclone archive does not match its published sha256 (${expectedHex}); refusing to install it`)
  }
}

/**
 * Compare two dotted versions.
 *
 * Only the numeric prefix of each segment counts, which is what rclone's
 * `v1.76.0` / `1.76.0` spellings need. A pre-release suffix sorts before its
 * release.
 */
export function compareRcloneVersion(left: string, right: string): number {
  const parse = (value: string): Array<number | string> =>
    value.replace(/^v/i, '').split(/[.+-]/).map(part => /^\d+$/.test(part) ? Number(part) : part)
  const a = parse(left)
  const b = parse(right)
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const x = a[index]
    const y = b[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return x - y
    } else if (typeof x === 'number') {
      return 1
    } else if (typeof y === 'number') {
      return -1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

/** Whether a reported rclone version is new enough to drive a mount. */
export function rcloneVersionSupported(version: string): boolean {
  const trimmed = version.trim()
  if (trimmed.length === 0) return false
  return compareRcloneVersion(trimmed, RCLONE_MIN_VERSION) >= 0
}

export interface RcloneFetchOptions {
  /** Injected for tests; defaults to the global `fetch`. */
  readonly fetchImpl?: typeof fetch
  readonly env?: NodeJS.ProcessEnv
  /** Override the detected platform (tests, cross-fetch). */
  readonly platform?: RclonePlatform
}

export interface RcloneFetchResult {
  readonly platform: RclonePlatform
  /** Where the executable was written. */
  readonly path: string
  /** Digest verified against the published value. Always `true` on success. */
  readonly verified: true
}

async function fetchBounded(url: string, cap: number, timeoutMs: number, fetchImpl: typeof fetch): Promise<Buffer> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' })
    if (!response.ok) throw new Error(`${url} answered ${response.status}`)
    const length = Number(response.headers.get('content-length') ?? '0')
    if (Number.isFinite(length) && length > cap) throw new Error(`${url} is ${length} bytes, over the ${cap}-byte limit`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > cap) throw new Error(`${url} sent ${bytes.length} bytes, over the ${cap}-byte limit`)
    return bytes
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Download, verify, unpack, and cache the rclone executable for this host.
 *
 * A checksum document that cannot be read is a **failure**, not a warning: this
 * binary is executed, so "could not verify" and "wrong bytes" are the same
 * answer. The only thing the operator can do about a missing checksum is pick a
 * different (manual) install route, which the error text names.
 */
export async function fetchRcloneBinary(options: RcloneFetchOptions = {}): Promise<RcloneFetchResult> {
  const env = options.env ?? process.env
  const fetchImpl = options.fetchImpl ?? fetch
  const platform = options.platform ?? rclonePlatformOf(process.platform, process.arch)
  if (platform === null) {
    throw new Error(`no rclone release build for ${process.platform}/${process.arch}; install rclone with your package manager so it is on PATH`)
  }
  // Two steps, because the site only publishes digests inside a versioned
  // directory: read the current release name, then address both files by it.
  const versionDocument = await fetchBounded(`${RCLONE_DOWNLOAD_HOST}/version.txt`, CHECKSUM_CAP, CHECKSUM_TIMEOUT_MS, fetchImpl)
  const version = rcloneVersionFromDocument(versionDocument.toString('utf8'))
  if (version === null) {
    throw new Error(`${RCLONE_DOWNLOAD_HOST}/version.txt did not name a release; install rclone with your package manager instead`)
  }
  const checksumDocument = await fetchBounded(rcloneChecksumUrl(version), CHECKSUM_CAP, CHECKSUM_TIMEOUT_MS, fetchImpl)
  const archiveUrl = rcloneVersionedArchiveUrl(platform, version)
  const archiveName = posix.basename(archiveUrl)
  const expected = checksumForArchive(checksumDocument.toString('utf8'), archiveName)
  if (expected === null) {
    throw new Error(`${rcloneChecksumUrl(version)} carries no sha256 for ${archiveName}; refusing to install an unverified binary (install rclone with your package manager instead)`)
  }
  const archive = await fetchBounded(archiveUrl, ARCHIVE_CAP, ARCHIVE_TIMEOUT_MS, fetchImpl)
  verifyArchive(archive, expected)
  const binary = binaryFromArchive(archive)
  if (binary === null) throw new Error(`the ${platform} rclone archive contains no rclone executable`)
  if (!binaryMatchesPlatform(binary, platform)) {
    throw new Error(`the ${platform} rclone archive does not hold a ${platform} executable`)
  }
  const path = await cacheRcloneBinary(platform, binary, env)
  return { platform, path, verified: true }
}


/**
 * Install a binary the operator already has on this machine.
 *
 * The offline route: a download can be blocked, or slower than a USB stick. The
 * bytes are validated exactly like a download — the platform's executable magic
 * must match, and the file must not be empty — then copied into the cache with
 * the same atomic write. There is no checksum here because a local file has no
 * published digest; the operator is the trust anchor, which is why this path
 * reports `verified: false` so the UI can say so.
 *
 * @returns the cached path and the platform it was installed for.
 */
export async function installRcloneFromFile(
  sourcePath: string,
  options: { readonly env?: NodeJS.ProcessEnv, readonly platform?: RclonePlatform } = {},
): Promise<{ path: string, platform: RclonePlatform, verified: false }> {
  const env = options.env ?? process.env
  const platform = options.platform ?? rclonePlatformOf(process.platform, process.arch)
  if (platform === null) {
    throw new Error(`no rclone release build for ${process.platform}/${process.arch}; install rclone with your package manager so it is on PATH`)
  }
  const resolved = String(sourcePath ?? '').trim()
  if (resolved.length === 0) throw new Error('a path to an rclone executable is required')
  if (!isAbsolute(resolved)) throw new Error(`the path must be absolute: ${resolved}`)
  // Check the size before reading: `readFile` on a multi-gigabyte file would
  // exhaust memory before any of the validation below runs.
  try {
    const info = await stat(resolved)
    if (!info.isFile()) throw new Error(`${resolved} is not a regular file`)
    if (info.size > LOCAL_BINARY_CAP) {
      throw new Error(`${resolved} is ${info.size} bytes, over the ${LOCAL_BINARY_CAP}-byte limit for an rclone executable`)
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('byte limit')) throw error
    if (error instanceof Error && error.message.includes('not a regular file')) throw error
    throw new Error(`cannot read ${resolved}: ${error instanceof Error ? error.message : String(error)}`)
  }
  let binary: Buffer
  try {
    // `readFile` follows a symlink; the operator pointed at it, and the bytes
    // are validated below, so a link to the right binary is acceptable here.
    binary = await readFile(resolved)
  } catch (error) {
    throw new Error(`cannot read ${resolved}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (binary.length === 0) throw new Error(`${resolved} is empty`)
  if (!binaryMatchesPlatform(binary, platform)) {
    throw new Error(`${resolved} does not look like a ${platform} executable; check that you picked the right file for this machine`)
  }
  const path = await cacheRcloneBinary(platform, binary, env)
  return { path, platform, verified: false }
}
