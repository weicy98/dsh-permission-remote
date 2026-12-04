/**
 * Real mounts for remote workspaces.
 *
 * A remote workspace's path is a local placeholder under `remoteRoot()`. The
 * conversation's tools talk to the SSH host directly, but every consumer the
 * plugin does not patch — the left file list, `@` completion, third-party
 * plugins that reach for `node:fs` — reads that placeholder as an ordinary
 * local directory. It is empty, so those consumers see nothing and a Git panel
 * reports "not a git repository".
 *
 * This module closes that gap at the filesystem level: it mounts the remote
 * directory onto the placeholder with rclone over SFTP, so the placeholder
 * really holds the remote tree. Nothing above it has to be taught about SSH.
 *
 * The design keeps four promises, each learned from a failure:
 *
 * - **The mountpoint must be empty.** rclone refuses a non-empty one, so a
 *   placeholder that already holds bytes is reported rather than mounted.
 * - **The daemon's pipes cannot stay connected.** `--daemon` forks, and the
 *   child inherits any pipe it was given; waiting on that pipe hangs forever.
 *   Every spawn here redirects to files.
 * - **The host key is not trusted on first use.** The fingerprint the operator
 *   already accepted lives in the host row; only a key that matches it is
 *   pinned for rclone. A mismatch refuses the mount.
 * - **The password never reaches a command line.** It is obscured and written
 *   to a 0600 config that is deleted as soon as the daemon has read it.
 */
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

import type { HostConfig } from './config.ts'
import { mapRemoteToLocal, remoteRoot } from './router.ts'
import { fingerprintMatches, type SecretMaterial } from './ssh-pool.ts'

/** Lifecycle of one mounted directory. */
export type MountState = 'mounted' | 'mounting' | 'absent' | 'failed'

/** One mount this manager owns, keyed by host and remote directory. */
export interface MountRecord {
  readonly hostId: string
  readonly remotePath: string
  /** Absolute local path the remote directory is mounted on. */
  readonly localPath: string
  readonly state: MountState
  /** Why the last attempt failed; empty when it did not. */
  readonly reason: string
  /**
   * Whether this mount is read-only.
   *
   * A read-only session must not gain a local write channel through the mount,
   * so the mount itself is read-only. Changing that requires a remount, which
   * `ensure` performs when the requested mode differs from the live one.
   */
  readonly readOnly: boolean
  /**
   * Consecutive failed recovery attempts since the last healthy mount.
   *
   * Bounded so a host that is simply gone does not turn into a remount storm:
   * every reader would otherwise retrigger `mounted → gone → remount → gone`.
   */
  readonly attempts: number
  /**
   * When the last attempt failed, for the retry cooldown.
   *
   * Without it every `ensure` call forks rclone again: creating a workspace,
   * opening a session, and the periodic check would each spawn a process against
   * a host that is simply down. 0 means "no recent failure".
   */
  readonly lastFailureAt: number
}

export interface MountManagerDeps {
  /** The current host list; a host removed mid-life stops being mounted. */
  readonly hostOf: (hostId: string) => HostConfig | undefined
  readonly secretOf: (host: HostConfig) => Promise<SecretMaterial>
  /** Absolute path of the rclone executable to drive. */
  readonly rclonePath: () => string | undefined
  /** `remoteRoot()` unless the caller overrides it (tests, migration). */
  readonly remoteRootOf?: () => string
  readonly logger?: { warn(message: string): void, info?(message: string): void }
  /** Directory for logs and the transient rclone config. */
  readonly stateDir?: () => string
  /**
   * Seconds rclone may reuse one directory listing. Read per attempt so a
   * settings change applies to the next mount, not only after a reload.
   */
  readonly dirCacheSecondsOf?: () => number
  /**
   * Whether the mount for this session's workspace must be read-only.
   *
   * The plugin asks per attempt; a session whose policy is `read-only` gets a
   * read-only mount, so the local directory cannot be written around the
   * remote sandbox.
   */
  readonly readOnlyFor?: (hostId: string, remotePath: string) => boolean
  /**
   * How long to wait after a failed mount before trying again, in milliseconds.
   *
   * Defaults to 30 s. It is not tied to the health-check cadence (two minutes):
   * an operator who fixes the cause can press "Remount all" to retry at once,
   * and a failing workspace does not need to be re-probed more often than this.
   */
  readonly retryCooldownMs?: number
  /**
   * Remove the delivery copies this plugin staged under one placeholder.
   *
   * Switching mounts on after a delivery written the degraded way leaves those
   * files in the placeholder, and rclone refuses a non-empty mountpoint. The
   * plugin knows exactly which paths it wrote (`stagedPlaceholders`), so it can
   * clear them without touching anything a user or another tool put there.
   *
   * Only the plugin's own copies are removed; a directory that still holds
   * anything else keeps failing with the "not empty" reason, which is correct.
   */
  readonly clearPluginStage?: (localPath: string) => Promise<number>
  /** Injected for tests: `ssh-keyscan` output for one host. */
  readonly scanKeys?: (host: string, port: number) => Promise<string>
  /** Injected for tests: is this path currently a mountpoint? */
  readonly isMounted?: (path: string) => Promise<boolean>
  /**
   * Injected for tests: release one stale FUSE entry.
   *
   * Production runs `fusermount3 -u`; a test needs to observe that the release
   * actually happened, because the `reaped` counter alone would still increment
   * if the call were dropped.
   */
  readonly unmount?: (path: string) => Promise<void>
  /** Injected for tests: spawn the mount command, resolve when it settled. */
  readonly spawnMount?: (binary: string, argv: readonly string[], logFile: string, signal?: AbortSignal) => Promise<{ code: number | null, stderr: string }>
  readonly now?: () => number
  /**
   * How many consecutive automatic remounts to attempt after a mount dies.
   *
   * Three is enough to ride out a transient network blip and short enough that
   * a permanently unreachable host stops being retried within one tick.
   */
  readonly maxRecoveryAttempts?: number
}

export interface MountManager {
  /** Every mount this manager has attempted, in insertion order. */
  list(): MountRecord[]
  /** Bring one directory up. Idempotent and single-flight. */
  ensure(hostId: string, remotePath: string, signal?: AbortSignal): Promise<MountState>
  /** Unmount one directory. A path that is not mounted is not an error. */
  release(hostId: string, remotePath: string): Promise<void>
  releaseHost(hostId: string): Promise<void>
  releaseAll(): Promise<void>
  /**
   * Reap dead mounts and bring healthy ones back.
   *
   * A FUSE mount whose rclone process died leaves the path answering
   * `Transport endpoint is not connected`; `mountpoint` already reports false,
   * but the stale entry must be cleared with `fusermount -u` before anything can
   * be mounted there again. This walks the live records, cleans those, and
   * remounts them with the mode the deps currently ask for.
   *
   * @returns how many mounts were re-established.
   */
  reconcile(signal?: AbortSignal): Promise<{ recovered: number, reaped: number, failed: number }>

  /** Drop the cached mount table for a host after its rows changed. */
  invalidateHost(hostId: string): void
  /**
   * Whether a local path sits inside any mounted directory.
   *
   * The filesystem seam only ever holds a target key, so the read path cannot
   * ask about one remote directory; it asks about a local path and walks the
   * mounted roots. Longest match wins, and a root that is merely a prefix
   * (`/a/b` for `/a/bc`) does not count.
   */
  coversPath(absolute: string): boolean
  onChange(listener: (record: MountRecord) => void): () => void
}

/**
 * Minimum gap between mount attempts for one workspace after a failure.
 *
 * Independent of the health-check cadence, which is two minutes: a fixed
 * cooldown means a workspace that keeps failing is retried at a predictable
 * rate whether or not a sweep happens to land in between.
 */
const RETRY_COOLDOWN_MS = 30_000

/**
 * Deadline for one rclone mount attempt.
 *
 * Comfortably longer than `--daemon-wait 20s` (the handshake) so a slow but
 * healthy link is not killed, and far shorter than the network's own timeout so
 * a scheduled check cannot hang on an unreachable host.
 */
export const MOUNT_TIMEOUT_MS = 60_000

/**
 * Directory-cache lifetime used when the caller supplies none.
 *
 * Mirrors `config.ts`'s default; kept local so this module has no import cycle
 * with the plugin config.
 */
export const MOUNT_DIR_CACHE_SECONDS_FALLBACK = 3

/** Marker in a failed record's reason once automatic recovery gave up. */
export const MOUNT_GAVE_UP = 'automatic remount gave up'

/** `hostId\0remotePath`, the one key every method uses. */
function keyOf(hostId: string, remotePath: string): string {
  return `${hostId}\u0000${remotePath}`
}

/** Default state directory under the harness home. */
function defaultStateDir(): string {
  return join(remoteRoot(), '.mount')
}

/**
 * Build the manager.
 *
 * Nothing here runs until {@link MountManager.ensure} is called, so constructing
 * it during plugin load is free.
 */
export function createMountManager(deps: MountManagerDeps): MountManager {
  const records = new Map<string, MountRecord>()
  const flights = new Map<string, Promise<MountState>>()
  const listeners = new Set<(record: MountRecord) => void>()
  const rootOf = deps.remoteRootOf ?? (() => remoteRoot())
  const dirOf = deps.stateDir ?? defaultStateDir
  const now = deps.now ?? Date.now

  /** Tell every listener about one transition; never touches the table. */
  const emit = (record: MountRecord): void => {
    for (const listener of listeners) {
      try {
        listener(record)
      } catch {
        // A listener must never break a mount.
      }
    }
  }

  /** Record one transition and notify, the normal path. */
  const publish = (record: MountRecord): void => {
    records.set(keyOf(record.hostId, record.remotePath), record)
    emit(record)
  }

  /** Re-publish a record, carrying its recovery counter forward. */
  const transition = (
    record: Omit<MountRecord, 'attempts' | 'lastFailureAt'>,
    attempts?: number,
    lastFailureAt?: number,
  ): void => {
    const previous = stateOf(record.hostId, record.remotePath)
    publish({
      ...record,
      attempts: attempts ?? previous?.attempts ?? 0,
      lastFailureAt: lastFailureAt ?? previous?.lastFailureAt ?? 0,
    })
  }

  const stateOf = (hostId: string, remotePath: string): MountRecord | undefined =>
    records.get(keyOf(hostId, remotePath))

  /** The placeholder path for one remote directory, or `null` when unmappable. */
  const localPathFor = (hostId: string, remotePath: string): string | null =>
    mapRemoteToLocal(hostId, remotePath, { ...process.env, DSH_SSH_REMOTE_ROOT: rootOf() })

  return {
    list() {
      return [...records.values()]
    },

    coversPath(absolute) {
      if (absolute.length === 0) return false
      for (const record of records.values()) {
        if (record.state !== 'mounted') continue
        const root = record.localPath
        if (absolute === root) return true
        // A separator is required so `/a/bc` is not "inside" `/a/b`.
        if (absolute.startsWith(root.endsWith('/') ? root : `${root}/`)) return true
      }
      return false
    },

    ensure(hostId, remotePath, signal) {
      const key = keyOf(hostId, remotePath)
      const running = flights.get(key)
      if (running !== undefined) return running
      // Cooldown: a host that just failed must not be re-spawned by the next
      // caller. Without this, creating a workspace, opening a session, and the
      // periodic check each fork rclone against a host that is simply down.
      const recent = stateOf(hostId, remotePath)
      const cooldown = deps.retryCooldownMs ?? RETRY_COOLDOWN_MS
      if (recent !== undefined && recent.state === 'failed' && recent.lastFailureAt > 0 && now() - recent.lastFailureAt < cooldown) {
        return Promise.resolve('failed')
      }
      const flight = (async (): Promise<MountState> => {
        try {
          return await mountOnce(hostId, remotePath, signal)
        } finally {
          flights.delete(key)
        }
      })()
      flights.set(key, flight)
      return flight
    },

    async release(hostId, remotePath) {
      await releaseOne(hostId, remotePath)
    },

    async releaseHost(hostId) {
      const rows = [...records.values()].filter(record => record.hostId === hostId)
      await Promise.all(rows.map(async record => await releaseOne(hostId, record.remotePath)))
      for (const [key, record] of records) {
        if (record.hostId === hostId) records.delete(key)
      }
    },

    async releaseAll() {
      const rows = [...records.values()]
      await Promise.all(rows.map(async record => await releaseOne(record.hostId, record.remotePath)))
    },

    async reconcile(signal?: AbortSignal) {
      const limit = deps.maxRecoveryAttempts ?? 3
      const probe = deps.isMounted ?? isMountpoint
      let recovered = 0
      let reaped = 0
      let failed = 0
      // Snapshot first: `ensure` rewrites the table while this runs.
      const rows = [...records.values()].filter(record => record.state === 'mounted' || record.state === 'failed')
      for (const record of rows) {
        if (signal?.aborted === true) break
        // A failed record with no mount to check is retried only while it has
        // budget left; a `mounted` one is verified for real.
        if (record.state === 'mounted' && await probe(record.localPath)) {
          // Healthy. A live mount resets the budget for future failures.
          if (record.attempts !== 0) transition({ ...record, state: 'mounted', reason: '' }, 0)
          continue
        }
        if (record.state === 'failed' && record.attempts >= limit) {
          // Out of budget: say so once and leave it to the operator. The check
          // is a prefix test because the stored reason is
          // `<marker> after N attempts; <original>`, which never equals the
          // marker itself — an equality check rewrote the record every tick.
          if (!record.reason.startsWith(MOUNT_GAVE_UP)) {
            const reason = `${MOUNT_GAVE_UP} after ${record.attempts} attempts; ${record.reason}`
            transition({ ...record, state: 'failed', reason }, record.attempts)
          }
          continue
        }
        // The mount is gone. `mountpoint` already reports false, but the stale
        // FUSE entry answers EIO until it is explicitly released, so clear it
        // before anything can be mounted on the same path.
        if (record.localPath.length > 0) {
          await (deps.unmount ?? unmountPath)(record.localPath).catch(() => undefined)
          reaped += 1
        }
        const attempt = record.attempts + 1
        // Record the attempt before retrying, so a crash in the retry path still
        // counts against the budget.
        transition({ ...record, state: 'failed', reason: record.reason }, attempt)
        const outcome = await mountOnce(record.hostId, record.remotePath, signal).catch(() => 'failed' as MountState)
        if (outcome === 'mounted') {
          recovered += 1
        } else {
          failed += 1
          const current = stateOf(record.hostId, record.remotePath)
          if (current !== undefined) transition({ ...current, state: 'failed' }, attempt)
        }
      }
      return { recovered, reaped, failed }
    },

    invalidateHost(hostId) {
      for (const [key, record] of records) {
        if (record.hostId === hostId) records.delete(key)
      }
    },

    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }

  /** Mount one directory, recording the outcome. Never throws. */
  async function mountOnce(hostId: string, remotePath: string, signal?: AbortSignal): Promise<MountState> {
    const localPath = localPathFor(hostId, remotePath)
    if (localPath === null) return fail(hostId, remotePath, '', 'the remote path cannot be mapped to a local placeholder')

    const wantedReadOnly = deps.readOnlyFor?.(hostId, remotePath) === true
    const mounted = deps.isMounted ?? isMountpoint
    if (await mounted(localPath)) {
      const current = records.get(keyOf(hostId, remotePath))
      // Already up. Adopt it unless the required write mode changed: a session
      // that became read-only must not keep a writable mount.
      //
      // With no record this process did not create it, so its write mode is
      // unknown. Record it as read-only: that is what the mount is assumed to
      // be for safety, and it matches the direction every other unknown here
      // resolves in. Claiming `wantedReadOnly` would record a writable mount as
      // read-only, which the mismatch check would then never correct.
      if (current === undefined) {
        // This process did not create the mount, so its write mode is UNKNOWN.
        // Whatever the record is set to, nothing has proven the kernel is
        // enforcing it — so both directions must remount rather than adopt:
        //   · wanted writable — adopting could hand a read-only mount to a
        //     session that needs to write;
        //   · wanted read-only — adopting a writable mount silently keeps the
        //     write channel the setting exists to close. Recording
        //     `readOnly: true` here (an earlier version did) made the record
        //     claim a guarantee nothing had applied.
        await (deps.unmount ?? unmountPath)(localPath).catch(() => undefined)
      } else if (current.readOnly === wantedReadOnly) {
        transition({ hostId, remotePath, localPath, state: 'mounted', reason: '', readOnly: wantedReadOnly }, 0)
        return 'mounted'
      } else {
        await (deps.unmount ?? unmountPath)(localPath).catch(() => undefined)
      }
    }

    const host = deps.hostOf(hostId)
    if (host === undefined) return fail(hostId, remotePath, localPath, `no configured host ${hostId}`)

    const binary = deps.rclonePath()
    if (binary === undefined) return fail(hostId, remotePath, localPath, 'rclone is not installed; install it from Settings → SSH hosts')

    // The mountpoint must exist and be empty: rclone refuses a non-empty one.
    // A delivery made while this workspace was unmounted leaves its copy here,
    // so give the plugin a chance to withdraw exactly those files before the
    // emptiness check. Anything left over is not ours and keeps the mount from
    // happening, with a reason that says so.
    try {
      await mkdir(localPath, { recursive: true })
      if (deps.clearPluginStage !== undefined) {
        const removed = await deps.clearPluginStage(localPath).catch(() => 0)
        if (removed > 0) {
          deps.logger?.info?.(`[@dsh-permission-remote] cleared ${removed} staged delivery copy(ies) from ${localPath} so it can be mounted`)
        }
      }
      const entries = await readdir(localPath)
      if (entries.length > 0) {
        return fail(hostId, remotePath, localPath, `${localPath} is not empty (${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}); rclone will not mount over it`)
      }
    } catch (error) {
      return fail(hostId, remotePath, localPath, `cannot prepare the mountpoint: ${describe(error)}`)
    }

    transition({ hostId, remotePath, localPath, state: 'mounting', reason: '', readOnly: wantedReadOnly })

    let configPath: string | undefined
    let written: RcloneConfig | undefined
    try {
      const pinned = await pinnedHostKeys(host, deps.scanKeys)
      if (pinned.length === 0) {
        return fail(hostId, remotePath, localPath, `the host key for ${host.host} does not match the fingerprint stored in Settings; refusing to mount over an unverified host`)
      }
      const secret = await deps.secretOf(host)
      written = await writeRcloneConfig(host, pinned, secret, value => obscureWithRclone(binary, value))
      configPath = written.path

      const logFile = join(dirOf(), `rclone-${hostId}-${now()}.log`)
      await mkdir(dirOf(), { recursive: true })
      const argv = buildMountArgv(host, remotePath, localPath, configPath, logFile, deps.dirCacheSecondsOf?.() ?? MOUNT_DIR_CACHE_SECONDS_FALLBACK, wantedReadOnly)
      const runner = deps.spawnMount ?? spawnMountProcess
      const result = await runner(binary, argv, logFile, signal)
      if (result.code !== 0) {
        return fail(hostId, remotePath, localPath, `rclone mount exited ${String(result.code)}: ${result.stderr.slice(0, 400)}`)
      }
      // `--daemon` returns once the mount is established, but a filesystem
      // that came up and immediately failed would still report 0; confirm.
      if (!await mounted(localPath)) {
        return fail(hostId, remotePath, localPath, 'rclone reported success but the path is not a mountpoint')
      }
      transition({ hostId, remotePath, localPath, state: 'mounted', reason: '', readOnly: wantedReadOnly }, 0, 0)
      deps.logger?.info?.(`[@dsh-permission-remote] mounted ${host.host}:${remotePath} on ${localPath}`)
      return 'mounted'
    } catch (error) {
      return fail(hostId, remotePath, localPath, describe(error))
    } finally {
      // The daemon reads the config at startup; once it is up the file is dead
      // weight and holds this host's password. The whole directory goes, not just
      // the file, or every mount would leave an empty `dsh-mount-*` behind.
      if (written !== undefined) {
        await rm(written.dir, { recursive: true, force: true }).catch(() => undefined)
      } else if (configPath !== undefined) {
        await rm(configPath, { force: true }).catch(() => undefined)
      }
    }
  }

  /**
   * Record a failed attempt and return its state.
   *
   * Every caller has the host, the remote path, and the local path already, so
   * the record is rewritten here rather than looked up: a failure before the
   * `'mounting'` publish would otherwise have nothing to update, and the reason
   * is the only thing the settings page has to show.
   */
  function fail(hostId: string, remotePath: string, localPath: string, reason: string): MountState {
    deps.logger?.warn(`[@dsh-permission-remote] mount skipped${localPath.length > 0 ? ` for ${localPath}` : ''}: ${reason}`)
    // Always record the failure, even without a local spelling: `status()` must
    // agree with what `ensure()` returned, and an operator looking at a host
    // whose id cannot be mapped needs to see why. `localPath` stays empty, and
    // `coversPath` skips an empty root, so this record can never claim a
    // mountpoint that does not exist.
    transition({ hostId, remotePath, localPath, state: 'failed', reason, readOnly: false }, undefined, now())
    return 'failed'
  }

  async function releaseOne(hostId: string, remotePath: string): Promise<void> {
    const key = keyOf(hostId, remotePath)
    const record = records.get(key)
    if (record === undefined) return
    const localPath = record.localPath
    const mounted = deps.isMounted ?? isMountpoint
    try {
      if (await mounted(localPath)) await (deps.unmount ?? unmountPath)(localPath)
    } catch {
      // A busy or already-gone mount is not this call's problem; the record goes
      // anyway so the read path stops trusting it.
    }
    records.delete(key)
    // Notify without re-inserting: `publish` writes into `records`, which would
    // resurrect the row this call just removed (a released mount must not keep
    // appearing in `list()`).
    emit({ hostId, remotePath, localPath, state: 'absent', reason: '', readOnly: false, attempts: 0, lastFailureAt: 0 })
  }
}

/** The rclone argv for one mount. Exported so a test can pin its shape. */
export function buildMountArgv(
  host: HostConfig,
  remotePath: string,
  localPath: string,
  configPath: string,
  logFile: string,
  /**
   * Seconds rclone may reuse one directory listing.
   *
   * The default matches `MOUNT_DIR_CACHE_SECONDS_DEFAULT` (3). It used to say 10,
   * which no caller ever used — the call site always passes a value — but it made
   * the readme look correct and hid the mismatch from anyone reading this file.
   */
  dirCacheSeconds = MOUNT_DIR_CACHE_SECONDS_FALLBACK,
  /** Mount read-only, so a sandboxed session cannot write through it. */
  readOnly = false,
): string[] {
  const cache = Math.max(2, Math.floor(dirCacheSeconds))
  return [
    '--config', configPath,
    'mount',
    // `<name>:` selects the config section; the path after it is remote-absolute.
    `${host.id}:${remotePath}`,
    localPath,
    '--daemon',
    // Without this, `--daemon` can exit before the filesystem is live and the
    // caller would report a mount that is not there yet.
    '--daemon-wait', '20s',
    // MEASURED, not assumed: `writes` is wrong here even though it reads like
    // "cache writes only". Under `writes`, when another process changes a file
    // on the host, rclone keeps the stale size and the content read fails with
    // `unexpected EOF` → `Input/output error`, permanently until remount. Under
    // `full` the same change is served coherently: the old bytes until the
    // metadata expires, then the new bytes. A broken read is worse than a
    // slightly stale one, so `full` is the correct mode for a workspace backing
    // a Git panel or a file tree.
    '--vfs-cache-mode', 'full',
    // Bound what `full` may hold on disk. SFTP files are fetched in chunks, so
    // this is the ceiling for the whole mount, not one file.
    '--vfs-cache-max-size', '4G',
    '--dir-cache-time', `${cache}s`,
    // SFTP has no change notification, so polling is a no-op here: rclone would
    // accept the flag and log nothing, leaving the impression that listings
    // refresh themselves. They don't — the cache simply expires. Polling is
    // therefore left off, and `dir-cache-time` is the documented bound.
    '--poll-interval', '0',
    '--log-file', logFile,
    // SFTP cannot watch a directory, but polling keeps long-lived listings live.
    '--sftp-idle-timeout', '5m',
    // Bound the TCP/SSH handshake itself, so an unreachable host fails inside
    // the deadline above instead of reaching it.
    '--contimeout', '20s',
    // A read-only session must not get a writable local view of the remote.
    ...readOnly ? ['--read-only'] : [],
  ]
}

/**
 * A written rclone config and the private directory that holds it.
 *
 * The directory is returned so the caller can remove the whole thing: the file
 * alone leaves an empty `dsh-mount-*` directory behind on every mount, which is
 * a slow leak in `/tmp`.
 */
export interface RcloneConfig {
  readonly path: string
  readonly dir: string
}

/**
 * The rclone config for one host, with the host key pinned.
 *
 * Written by the caller to a 0600 temp file and removed immediately after the
 * daemon starts, so the password never lives in a durable file.
 */
export async function writeRcloneConfig(
  host: HostConfig,
  pinned: string,
  secret: SecretMaterial,
  obscure?: (value: string) => Promise<string>,
): Promise<RcloneConfig> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-mount-'))
  const path = join(dir, `${host.id}.conf`)
  const lines = [
    `[${host.id}]`,
    'type = sftp',
    `host = ${host.host}`,
    `port = ${host.port}`,
    `user = ${host.username}`,
    'shell_type = unix',
    `host_keys = ${pinned}`,
  ]
  const password = secret.password
  if (typeof password === 'string' && password.length > 0) {
    if (obscure === undefined) {
      // Refuse rather than write a plaintext password: rclone accepts
      // `password`, but a durable plaintext credential is exactly what the
      // credential store exists to avoid. A caller that must authenticate has
      // to supply the obscuring step (production always does).
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      throw new Error(`host ${host.id}: refusing to write a plaintext password into an rclone config`)
    }
    lines.push(`pass = ${await obscure(password)}`)
  } else if (host.auth === 'key' && host.privateKeyPath.length > 0) {
    lines.push(`key_file = ${host.privateKeyPath}`)
  } else if (typeof secret.passphrase === 'string' && secret.passphrase.length > 0) {
    // A key with a passphrase needs the key file; the passphrase alone cannot
    // authenticate. Report it instead of writing a config that cannot work.
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    throw new Error(`host ${host.id} authenticates with a private key; set privateKeyPath so rclone can read it`)
  }
  await writeFile(path, `${lines.join('\n')}\n`, { mode: 0o600 })
  return { path, dir }
}

/**
 * The pinned host-key entries for one host, as rclone's `host_keys` value.
 *
 * Only a key that matches the fingerprint already stored in the host row is
 * pinned. The row may hold either the current base64 spelling or the legacy
 * hex one, and `fingerprintMatches` is the one place that knows both.
 *
 * @returns `"<algo> <blob>"` joined by commas, or `''` when nothing matched.
 */
export async function pinnedHostKeys(
  host: HostConfig,
  scan?: (host: string, port: number) => Promise<string>,
): Promise<string> {
  const stored = host.fingerprint.trim()
  if (stored.length === 0) return ''
  const scanKeys = scan ?? scanHostKeys
  let keys: string
  try {
    keys = await scanKeys(host.host, host.port)
  } catch {
    return ''
  }
  const pinned: string[] = []
  for (const line of keys.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 3) continue
    const [algorithm, blob] = [parts[1] ?? '', parts[2] ?? '']
    if (algorithm.length === 0 || blob.length === 0) continue
    const digest = fingerprintOfBlob(blob)
    if (digest === null) continue
    if (!fingerprintMatches(stored, digest)) continue
    pinned.push(`${algorithm} ${blob}`)
  }
  return pinned.join(',')
}

/**
 * The OpenSSH `SHA256:` fingerprint of a base64 key blob.
 *
 * The fingerprint is the digest of the raw key, not of the base64 text, which
 * is why this decodes first. Returning a `Buffer` keeps the two spellings that
 * {@link fingerprintMatches} accepts available.
 */
export function fingerprintOfBlob(blob: string): Buffer | null {
  let raw: Buffer
  try {
    raw = Buffer.from(blob, 'base64')
  } catch {
    return null
  }
  // `Buffer.from` never throws on bad input; it silently decodes what it can.
  // Re-encoding catches a blob that was not base64 to begin with.
  if (raw.length === 0 || raw.toString('base64').replace(/=+$/, '') !== blob.replace(/=+$/, '')) return null
  return createHash('sha256').update(raw).digest()
}

/**
 * Obscure one password with this rclone's own encoder.
 *
 * The value travels on **stdin**, never on the command line: an argv is visible
 * to every process on the machine through `ps`. rclone's `obscure` is
 * reversible, not a hash — it exists so a config file does not hold a readable
 * password, and the config is deleted as soon as the daemon starts.
 */
export async function obscureWithRclone(binary: string, password: string): Promise<string> {
  const { spawn: spawnChild } = await import('node:child_process')
  return await new Promise<string>((resolve, reject) => {
    const child = spawnChild(binary, ['obscure', '-'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('rclone obscure timed out'))
    }, 15_000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', code => {
      clearTimeout(timer)
      const value = out.trim()
      if (code !== 0 || value.length === 0) {
        reject(new Error(`rclone obscure exited ${String(code)}${err.length > 0 ? `: ${err.trim().slice(0, 200)}` : ''}`))
        return
      }
      resolve(value)
    })
    // A binary that exits before reading stdin (a stub, a wrong executable, a
    // crash) makes the write fail with EPIPE. The exit status is the real
    // answer then, so the write error is swallowed here and reported by
    // `close`/`error` instead of surfacing as an unhandled stream error.
    child.stdin.on('error', () => undefined)
    // No trailing newline. `rclone obscure -` reads stdin and appends its own
    // newline to the plaintext, so a newline written here would be encoded
    // twice; rclone strips one line ending when it decodes `pass`, which is why
    // a single trailing newline still authenticates. Verified against a live
    // host: `printf %s "$pw" | rclone obscure -` authenticates.
    child.stdin.end(password)
  })
}

/**
 * How long one host's scanned keys are reused.
 *
 * A host key does not rotate minute to minute, and every mount used to pay for
 * its own `ssh-keyscan` — six workspaces on one host meant six scans of the same
 * sshd. Five minutes is short enough that a rotation is picked up by the next
 * reconcile and long enough that a burst of mounts costs one scan. A stale
 * entry cannot authenticate anything: `fingerprintMatches` still has to accept
 * the key against the row, so a rotated key simply fails the mount.
 */
const KEYSCAN_TTL_MS = 5 * 60_000

const keyscanCache = new Map<string, { at: number, keys: string }>()

/** Drop every cached scan; a test or a settings change may call this. */
export function clearKeyscanCache(): void {
  keyscanCache.clear()
}

/**
 * Scan once per host:port per {@link KEYSCAN_TTL_MS}.
 *
 * Split from {@link scanHostKeys} so the cache can be exercised without a live
 * sshd. Only a real answer is remembered: caching a failure would keep a host
 * unmountable for the whole TTL after one transient scan error.
 */
export async function scanHostKeysCached(
  host: string,
  port: number,
  scanner: (host: string, port: number) => Promise<string>,
  now: () => number = Date.now,
): Promise<string> {
  const key = `${host}\u0000${port}`
  const at = now()
  const cached = keyscanCache.get(key)
  if (cached !== undefined && at - cached.at < KEYSCAN_TTL_MS) return cached.keys
  const keys = await scanner(host, port)
  if (keys.trim().length > 0) keyscanCache.set(key, { at, keys })
  return keys
}

/** `ssh-keyscan` output for one host, or a rejection when it says nothing. */
export async function scanHostKeys(host: string, port: number, now: () => number = Date.now): Promise<string> {
  return await scanHostKeysCached(host, port, runKeyscan, now)
}

/** The real `ssh-keyscan` call behind {@link scanHostKeys}. */
async function runKeyscan(host: string, port: number): Promise<string> {
  const { execFile } = await import('node:child_process')
  return await new Promise<string>((resolve, reject) => {
    execFile('ssh-keyscan', ['-p', String(port), '-T', '5', host], { timeout: 15_000 }, (error, stdout) => {
      if (error !== null) reject(error)
      else resolve(String(stdout))
    })
  })
}

/** Whether a path is currently a mountpoint, via the host's own check. */
async function isMountpoint(path: string): Promise<boolean> {
  const { execFile } = await import('node:child_process')
  return await new Promise<boolean>((resolve) => {
    execFile('mountpoint', ['-q', path], { timeout: 5_000 }, error => resolve(error === null))
  })
}

/** Unmount one path, preferring the unprivileged helper. */
export async function unmountPath(path: string, run?: (argv: string[]) => Promise<number>): Promise<void> {
  const { execFile } = await import('node:child_process')
  const invoke = run ?? (async (argv: string[]) => await new Promise<number>((resolve) => {
    execFile(argv[0]!, argv.slice(1), { timeout: 20_000 }, error => {
      resolve(error === null ? 0 : typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1)
    })
  }))
  for (const candidate of [['fusermount3', '-u', path], ['fusermount', '-u', path], ['umount', path]]) {
    const code = await invoke(candidate).catch(() => 1)
    if (code === 0) return
  }
  throw new Error(`could not unmount ${path}`)
}

/**
 * Run the mount command with its output on files, never on pipes.
 *
 * `--daemon` forks a child that would inherit a pipe and hold it open, so a
 * caller waiting for the pipe to close waits for the daemon to exit — which is
 * the entire point of running it. Redirecting to a file keeps the wait finite.
 */
export async function spawnMountProcess(
  binary: string,
  argv: readonly string[],
  logFile: string,
  signal?: AbortSignal,
  timeoutMs = MOUNT_TIMEOUT_MS,
): Promise<{ code: number | null, stderr: string }> {
  const { open } = await import('node:fs/promises')
  const handle = await open(logFile, 'w')
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(binary, [...argv], {
        stdio: ['ignore', handle.fd, handle.fd],
        detached: true,
        windowsHide: true,
        signal,
      })
      // MEASURED: `--daemon-wait` only bounds rclone's own handshake. Against an
      // unreachable host the parent process was still alive after 300 s, so the
      // wait needs its own deadline — otherwise a scheduled health check blocks
      // on a dead host for as long as the network does.
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // Already gone.
        }
        reject(new Error(`rclone mount did not settle within ${timeoutMs} ms`))
      }, timeoutMs)
      const settle = (): void => { clearTimeout(timer) }
      child.on('error', error => { settle(); reject(error) })
      child.on('exit', code => { settle(); resolve({ code, stderr: '' }) })
    })
  } finally {
    await handle.close().catch(() => undefined)
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
