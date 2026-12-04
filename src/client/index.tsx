import { useEffect, useRef, useState, type JSX, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import en from '../../locale/en.json' with { type: 'json' }
import zh from '../../locale/zh.json' with { type: 'json' }
import { callHost, changeRemoteRoot, exportHosts, importHosts, installRipgrep, purgeHost as purgeHostRequest, readHosts, readRemoteRootInfo, readWorkspaces, installRclone, installRcloneFromPath, readMountDeps, readMountStatus, remountAll, writeMountDirCacheSeconds, writeMountEnabled, writeMountReadOnly, writeRgRegistry, writeTagWorkspaceTitles, writeTransferLimits, TRANSFER_TIMEOUT_MS_MAX, type ClientFace, type DeletedHostView, type HostView, type RemoteRootChange, type RemoteRootInfo, type RemoteWorkspaceView, type MountDeps, type MountPolicy, type MountStatusView, type RunnerView } from './api.ts'
import { blankDraft, clampActive, createTarget, draftPortValid, filterEntries, isPathQuery, joinPath, matchRange, mergeEditedHost, parentDir, pickCompletion, resolveUnder, splitPath, stepActive, toDraft, type Draft } from './draft.ts'
import { importNeedsConfirm } from './import-risk.ts'
import { rootPromptFor, type RootPrompt } from './root-prompt.ts'
import { installStyles } from './styles.ts'

export const inject = ['remote', 'remote.settings', 'connection', 'slots', 'locale']

const NS = 'permission-remote'

/**
 * One id for the sidebar row and the main panel it selects. The sidebar
 * resolves an icon row's id against the layout's keyed `main` slot, so a row
 * without a matching key throws on click instead of opening anything.
 */
const PANEL_ID = 'permission-remote'

type TabId = 'hosts' | 'deleted' | 'settings' | 'help'

/** The page mixes unrelated concerns; each tab owns one. */
const TABS: ReadonlyArray<{ id: TabId, label: string }> = [
  { id: 'hosts', label: 'tabHosts' },
  { id: 'deleted', label: 'tabDeleted' },
  { id: 'settings', label: 'tabSettings' },
  { id: 'help', label: 'tabHelp' },
]

/** Localised label for one mount state. */
function mountStateLabel(t: (key: string) => string, state: string): string {
  switch (state) {
    case 'mounted': return t('mountStateMounted')
    case 'mounting': return t('mountStateMounting')
    case 'failed': return t('mountStateFailed')
    default: return t('mountStateAbsent')
  }
}

/**
 * One line summarising every workspace's mount.
 *
 * "5/6 已挂载" when healthy, and the failing count first when not: the operator
 * needs to know there is something to look at before reading any row.
 */
export function mountBarSummary(t: (key: string) => string, rows: readonly MountStatusView[]): string {
  const wanted = rows.filter(row => row.wanted)
  const mounted = wanted.filter(row => row.state === 'mounted').length
  // Everything the settings want mounted but that is not up. A `failed` row is
  // the common case, but `absent` (never came up) and `mounting` are just as
  // worth reporting: counting only `failed` showed "0/1 已挂载" with no hint that
  // one workspace needed attention.
  const pending = wanted.length - mounted
  if (pending > 0) return `${t('mountBarPending')} ${pending} · ${mounted}/${wanted.length} ${t('mountStateMounted')}`
  if (wanted.length === 0) return t('mountStateOffByPolicy')
  return `${mounted}/${wanted.length} ${t('mountStateMounted')}`
}

/**
 * Mount state indexed by workspace.
 *
 * The host card already lists its workspaces, so the mount state belongs on
 * those rows rather than in a second list of the same workspaces further down
 * the page. Keyed by `hostId` + remote path, which is how a workspace is
 * identified everywhere else.
 */
function mountStateIndex(rows: readonly MountStatusView[]): Map<string, MountStatusView> {
  const index = new Map<string, MountStatusView>()
  for (const row of rows) index.set(`${row.hostId}\u0000${row.remotePath}`, row)
  return index
}

const MANUAL = [
  // Match the installer's `;` on purpose: a broken third-party apt source makes
  // `apt-get update` fail forever, and `&&` would then skip the install.
  { title: 'Debian/Ubuntu', command: 'sudo apt-get update; sudo apt-get install -y bubblewrap' },
  { title: 'Fedora/RHEL', command: 'sudo dnf install -y bubblewrap' },
  { title: 'Arch', command: 'sudo pacman -S bubblewrap' },
  { title: 'Alpine', command: 'sudo apk add bubblewrap' },
] as const

interface SectionProps {
  /** Supplied by the settings shell only; the main panel has none. */
  close?: () => void
  ctx: ClientFace
  t: (key: string) => string
  /** Present only in the main panel, where it returns to the conversation. */
  onClose?: () => void
}

/**
 * The sidebar row draws the glyph only: `size` is the requested square edge,
 * `active` marks the selected row and is carried by the shell, not by us.
 */
interface PanelIconProps {
  size: number
  active: boolean
}

/** The main panel's own close affordance, from the layout navigation face. */
interface LayoutApi {
  selectPanel(id: string | null): void
}

interface LocaleApi {
  register(ns: string, lang: string, dict: Record<string, string>): () => void
  bind(ns: string): (key: string) => string
}

/** `tagWorkspaces` returns the refreshed rows together with how many changed. */
interface WorkspaceTagResult {
  items?: RemoteWorkspaceView[]
  deleted?: DeletedHostView[]
  changed?: number
}

export function apply(ctx: ClientFace & {
  locale: LocaleApi
  slots: {
    inject(name: string, register: () => () => void): () => void
    register<P>(options: object, component: (props: P) => JSX.Element): () => void
  }
  effect(dispose: () => void, label?: string): void
  get?(name: string): unknown
}): void {
  installStyles()
  ctx.effect(() => ctx.locale.register(NS, 'zh', zh), 'dsh-permission-remote: zh')
  ctx.effect(() => ctx.locale.register(NS, 'en', en), 'dsh-permission-remote: en')
  const nav = ctx.locale.bind(NS)
  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'permission-remote',
    order: 80,
    label: () => nav('nav'),
    locale: NS,
    inject: () => ({ ctx }),
  }, Section)), 'dsh-permission-remote: settings section')

  // The panel pair is optional: a host without the sidebar/list contracts
  // still gets the settings section above, and `inject` simply never fires.
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
    inject: () => ({ ctx, onClose: closePanel }),
  }, PanelPage)), 'dsh-permission-remote: main panel')
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PANEL_ID,
    // Plugins is 0 and the task manager 10; sit after them, before the rest.
    order: 30,
    label: () => nav('panel'),
    locale: NS,
  }, PanelIcon)), 'dsh-permission-remote: sidebar panel')

  /** `null` returns to the current conversation without touching the Session. */
  function closePanel(): void {
    const layout = typeof ctx.get === 'function' ? ctx.get('layout') : undefined
    const select = (layout as LayoutApi | undefined)?.selectPanel
    if (typeof select === 'function') select.call(layout, null)
  }
}

/**
 * The sidebar glyph: a terminal prompt over a server rack, drawn at the edge
 * the shell asks for. Stroke width 1 matches the shipped panel icons, and
 * `currentColor` lets the row's hover/selected states drive the colour.
 */
function PanelIcon({ size }: PanelIconProps): JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1.5" y="1.5" width="13" height="5" rx="1.5" />
      <rect x="1.5" y="9.5" width="13" height="5" rx="1.5" />
      <path d="M4 4h.01M4 12h.01M6.5 4h2M6.5 12h2" />
    </svg>
  )
}

/**
 * The main panel's frame. The centre column is the whole panel, so it owns
 * the scroll box and the desktop title-bar clearance itself; the settings
 * page underneath is a fixed-width card and would touch both edges here.
 *
 * `onClose` travels through untouched: Section reads it to know it is in the
 * panel and to render the way back.
 */
function PanelPage(props: SectionProps): JSX.Element {
  return (
    <div className="dsh-ssh-panel">
      <div className="dsh-ssh-panel-inner">
        <Section {...props} />
      </div>
    </div>
  )
}

function Section(props: SectionProps): JSX.Element {
  const { ctx, t } = props
  /**
   * In the main panel there is no surrounding shell to close, so the way back
   * is our own. The settings shell is the only owner that supplies `close`.
   */
  const panel = typeof props.onClose === 'function'
  const [hosts, setHosts] = useState<HostView[]>([])
  const [draft, setDraft] = useState<Draft>(blankDraft())
  /** The add/edit form is a dialog; nothing renders it until opened. */
  const [formOpen, setFormOpen] = useState(false)
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const [secret, setSecret] = useState('')
  const [message, setMessage] = useState('')
  const [tone, setTone] = useState<'ok' | 'warn'>('ok')
  // `browsing` owns the directory panel; status and trust render inside their host row.
  const [browsing, setBrowsing] = useState('')
  const [listed, setListed] = useState(false)
  // Each panel is tagged with its host and rendered inside that host's row, so
  // probing one host never shows another host's probe or fingerprint offer.
  // `banner` is the greeting the remote printed; it belongs beside the probe
  // result it arrived with, not in the page-level message.
  const [status, setStatus] = useState<{ hostId: string, runner: RunnerView, banner: string } | null>(null)
  const [installLog, setInstallLog] = useState<{ hostId: string, text: string } | null>(null)
  const [dir, setDir] = useState('/')
  const [entries, setEntries] = useState<Array<{ name: string, path: string }>>([])
  /**
   * The box's text. It is two things at once: a local name filter over the
   * listing already on screen, and — once it contains a path — the path being
   * completed, which does ask the remote for the directory it names. `pathMode`
   * decides which, and is sticky: a typed path stays a path until the box is
   * cleared, so deleting the last separator cannot silently become a name
   * filter over a directory the operator did not choose.
   */
  const [filter, setFilter] = useState('')
  /** Whether the box's text is a path (sticky until the box is cleared). */
  const [pathMode, setPathMode] = useState(false)
  /**
   * The directory a relative path in the box resolves against: the one the box
   * was empty in. It stays put while the box holds a path, because the panel
   * walks with the path — resolving `a/b` against the `a` just entered would
   * look for `a/a/b`.
   */
  const [origin, setOrigin] = useState('/')
  /**
   * The path-mode request whose listing is on screen. `null` means the listing
   * came from an explicit navigation, not from the box; a mismatch means the box
   * has moved on and the rows still on screen belong to another directory.
   */
  const [shown, setShown] = useState<string | null>(null)
  /** Why the box's directory could not be listed; only shown for its request. */
  const [baseError, setBaseError] = useState<{ request: string, text: string } | null>(null)
  /**
   * Failure of a listing request, shown inside the picker. A mistyped path has
   * to be explained where it was typed: the page message sits at the top, far
   * above a picker opened on the third host.
   */
  const [pathError, setPathError] = useState('')
  /**
   * Highlighted row of the listing, as an index into the filtered rows and not
   * into `entries`: the filter can shrink the list while a row is highlighted,
   * so `-1` means nothing is highlighted and the index is clamped at render.
   * It is separate from DOM focus, because the arrow keys must keep focus in
   * the filter box — otherwise a keypress would leave the field you are typing
   * in just to move one row.
   */
  const [active, setActive] = useState(-1)
  /**
   * New-folder row under the listing. `null` is closed; a string is the name
   * being typed. Kept apart from `filter` so creating a folder never discards
   * the query the operator is browsing with.
   */
  const [newFolder, setNewFolder] = useState<string | null>(null)
  const newFolderRef = useRef<HTMLInputElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([])
  /**
   * A completion the operator just accepted: the row already carries the
   * directory's canonical path, so the listing can start from it instead of
   * asking the remote to resolve the accepted text again.
   */
  const known = useRef<{ request: string, path: string } | null>(null)
  /** The open picker's card, scrolled into view when a host is opened. */
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [pendingTrust, setPendingTrust] = useState<{ hostId: string, fingerprint: string } | null>(null)
  const [workspaces, setWorkspaces] = useState<RemoteWorkspaceView[]>([])
  const [deleted, setDeleted] = useState<DeletedHostView[]>([])
  const [openWorkspaces, setOpenWorkspaces] = useState<Record<string, boolean>>({})
  const [tagTitles, setTagTitles] = useState(true)
  const [rgRegistry, setRgRegistry] = useState('')
  /** Transfer ceiling in bytes; empty or "0" means no ceiling. */
  const [transferMaxDraft, setTransferMaxDraft] = useState('')
  /** Transfer deadline in milliseconds; empty or "0" means no deadline. */
  const [transferTimeoutDraft, setTransferTimeoutDraft] = useState('')
  const [rootInfo, setRootInfo] = useState<RemoteRootInfo | null>(null)
  const [rootDraft, setRootDraft] = useState('')
  const [mountEnabled, setMountEnabled] = useState(false)
  const [mountReadOnly, setMountReadOnly] = useState(true)
  const [mountCacheDraft, setMountCacheDraft] = useState('3')
  const [mountDeps, setMountDeps] = useState<MountDeps | null>(null)
  const [mountInstallLog, setMountInstallLog] = useState('')
  const [rclonePathDraft, setRclonePathDraft] = useState('')
  const [mountRows, setMountRows] = useState<MountStatusView[]>([])
  const [rootPrompt, setRootPrompt] = useState<RootPrompt | null>(null)
  /** Set once the operator accepts the "sessions are open" prompt. */
  const rootForceRef = useRef(false)
  const [importConfirm, setImportConfirm] = useState(false)
  /** Parsed file held until the operator accepts an address change or a looser ops policy. */
  const [importRisk, setImportRisk] = useState<{ payload: unknown, mode: 'merge' | 'replace' } | null>(null)
  const importInputRef = useRef<HTMLInputElement | null>(null)
  const importModeRef = useRef<'merge' | 'replace'>('merge')
  const [revision, setRevision] = useState(0)
  /** Which tab is showing. The page holds four unrelated groups of controls. */
  const [tab, setTab] = useState<TabId>('hosts')
  /** Host awaiting the second click on Purge; guards a destructive action. */
  const [purgeTarget, setPurgeTarget] = useState('')

  async function reload(): Promise<HostView[]> {
    const loaded = await readHosts(ctx)
    setHosts(loaded.hosts)
    setTagTitles(loaded.tagWorkspaceTitles)
    setRgRegistry(loaded.rgRegistry)
    setTransferMaxDraft(String(loaded.transferMaxBytes))
    setTransferTimeoutDraft(String(loaded.transferTimeoutMs))
    setRootDraft(loaded.remoteRoot)
    setMountEnabled(loaded.mountEnabled)
    setMountReadOnly(loaded.mountReadOnlyWhenSandboxed)
    setMountCacheDraft(String(loaded.mountDirCacheSeconds))
    setRevision(loaded.revision)
    return loaded.hosts
  }

  /** The effective placeholder root and its default, for the field's hint. */
  async function reloadRoot(): Promise<void> {
    try {
      setRootInfo(await readRemoteRootInfo(ctx))
    } catch {
      setRootInfo(null)
    }
  }

  async function toggleTagTitles(enabled: boolean): Promise<void> {
    setBusy(true)
    try {
      await writeTagWorkspaceTitles(ctx, enabled, revision)
      setTagTitles(enabled)
      const saved = await readHosts(ctx)
      setRevision(saved.revision)
      // Enabling the switch should label the existing workspaces now, not on
      // the next plugin load.
      if (enabled) {
        const tagged = await callHost<WorkspaceTagResult>(ctx, 'tagWorkspaces', {})
        const changed = tagged.changed ?? 0
        note(changed > 0 ? `${changed} ${t('titlesUpdated')}` : t('tagToggleSaved'))
      } else {
        note(t('tagToggleSaved'))
      }
      await reloadWorkspaces()
    } catch (error) {
      // A stale revision means another tab wrote first; re-read and let the user retry.
      await reload().catch(() => undefined)
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /** Workspace rows and tombstones always arrive together. */
  function applyTagged(tagged: WorkspaceTagResult): number {
    if (Array.isArray(tagged.items)) setWorkspaces(tagged.items)
    if (Array.isArray(tagged.deleted)) setDeleted(tagged.deleted)
    return tagged.changed ?? 0
  }

  async function reloadWorkspaces(): Promise<void> {
    const listed = await readWorkspaces(ctx)
    setWorkspaces(listed.items)
    setDeleted(listed.deleted)
  }

  useEffect(() => {
    // A host without the newer workspace RPC still has to list and save hosts.
    void reload().catch(error => fail(error))
    void reloadRoot()
    // Probe the mount dependencies on open, not only after the switch is turned
    // on: the status line is what tells an operator whether this machine can
    // mount at all, and it must answer before they commit to enabling it.
    void reloadMountDeps()
    // Load the per-workspace list too. It is an in-memory read on the host, and
    // leaving it empty until a manual refresh made an already-mounted setup look
    // like nothing was mounted at all.
    void reloadMountRows()
    void reloadWorkspaces().catch(() => setWorkspaces([]))
  }, [])

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog === null) return
    // `open` alone is a static element: no backdrop, no focus trap, no Esc.
    if (formOpen && !dialog.open) dialog.showModal()
    if (!formOpen && dialog.open) dialog.close()
  }, [formOpen])

  function fail(error: unknown): void {
    setTone('warn')
    setMessage(error instanceof Error ? error.message : String(error))
  }

  function note(text: string): void {
    setTone('ok')
    setMessage(text)
  }

  async function saveDraft(): Promise<void> {
    setBusy(true)
    setMessage('')
    try {
      const id = draft.id || newId()
      const latest = hosts.find(item => item.id === id)
      const next = mergeEditedHost(latest, { ...draft, id })
      const moved = latest !== undefined && (latest.host !== next.host || latest.port !== next.port)
      await callHost(ctx, 'saveHost', next)
      // Remember the generated id before the credential call: a failure there
      // would make the retry mint a second host row for the same server.
      setDraft(current => ({ ...current, id }))
      if (next.auth === 'password' || secret.trim().length > 0) {
        await callHost(ctx, 'saveSecret', {
          hostId: id,
          password: next.auth === 'password' && secret.trim().length > 0 ? secret : undefined,
          passphrase: next.auth === 'key' && secret.trim().length > 0 ? secret : undefined,
        })
      }
      setSecret('')
      setDraft(blankDraft())
      setFormOpen(false)
      if (moved && status?.hostId === id) setStatus(null)
      await Promise.all([reload(), reloadWorkspaces()])
      note(moved ? `${t('saved')} ${t('retrust')}` : t('saved'))
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  function beginAdd(): void {
    setDraft(blankDraft())
    setSecret('')
    setPendingTrust(null)
    setMessage('')
    setTone('ok')
    setFormOpen(true)
  }

  function beginEdit(host: HostView): void {
    setDraft(toDraft(host))
    setSecret('')
    setPendingTrust(null)
    setMessage('')
    setTone('ok')
    setFormOpen(true)
  }

  function cancelEdit(): void {
    setDraft(blankDraft())
    setSecret('')
    setFormOpen(false)
  }

  async function test(host: HostView): Promise<void> {
    setBusy(true)
    setMessage('')
    // Nothing from the previous host may stay on screen while this one is probed.
    setStatus(null)
    setPendingTrust(null)
    setInstallLog(null)
    try {
      const offered = await callHost<{ fingerprint: string, trusted: boolean, banner: string }>(ctx, 'testConnection', { hostId: host.id })
      if (!offered.trusted) {
        // The row shows the offer and the fingerprint; the page message would
        // repeat both. A stale probe from the previous host must go too.
        setPendingTrust({ hostId: host.id, fingerprint: offered.fingerprint })
        setMessage('')
        return
      }
      // One result block: the row's own status panel. Writing the same outcome
      // to the page message showed it twice.
      setMessage('')
      setStatus({
        hostId: host.id,
        banner: offered.banner,
        runner: await callHost<RunnerView>(ctx, 'probe', { hostId: host.id, refresh: true }),
      })
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  async function trust(host: HostView): Promise<void> {
    // The offered fingerprint belongs to the host it was issued for.
    if (pendingTrust === null || pendingTrust.hostId !== host.id) return
    setBusy(true)
    try {
      await callHost(ctx, 'trustFingerprint', { hostId: host.id, fingerprint: pendingTrust.fingerprint })
      setPendingTrust(null)
      await reload()
      note(t('trusted'))
      setStatus({ hostId: host.id, banner: '', runner: await callHost<RunnerView>(ctx, 'probe', { hostId: host.id, refresh: true }) })
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /** Save the npm registry; empty restores npmjs. */
  async function saveRegistry(): Promise<void> {
    setBusy(true)
    try {
      await writeRgRegistry(ctx, rgRegistry.trim(), revision)
      const saved = await readHosts(ctx)
      setRgRegistry(saved.rgRegistry)
      setRevision(saved.revision)
      note(t('registrySaved'))
    } catch (error) {
      await reload().catch(() => undefined)
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /** Save the transfer ceiling and deadline; empty or "0" means no limit. */
  /** Reload the two host-side dependencies a mount needs. */
  async function reloadMountDeps(): Promise<void> {
    try {
      setMountDeps(await readMountDeps(ctx))
    } catch {
      setMountDeps(null)
    }
  }

  async function toggleMount(enabled: boolean): Promise<void> {
    setBusy(true)
    try {
      await writeMountEnabled(ctx, enabled, revision)
      setMountEnabled(enabled)
      await reload()
      note(t('mountSaved'))
      // Turning it on is when the dependencies start to matter.
      if (enabled) {
        await reloadMountDeps()
        setMountRows((await readMountStatus(ctx)).mounts)
      }
    } catch (error) {
      note(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  async function toggleMountReadOnly(enabled: boolean): Promise<void> {
    setBusy(true)
    try {
      await writeMountReadOnly(ctx, enabled, revision)
      setMountReadOnly(enabled)
      await reload()
    } catch (error) {
      note(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  /** Re-read what each workspace's mount is doing. */
  async function reloadMountRows(): Promise<void> {
    try {
      setMountRows((await readMountStatus(ctx)).mounts)
    } catch {
      setMountRows([])
    }
  }

  /** Ask the host to reap dead mounts and bring them back. */
  async function remountEverything(): Promise<void> {
    setBusy(true)
    try {
      const result = await remountAll(ctx)
      setMountRows(result.mounts)
      note(`${t('mountRemounted')} ${result.recovered}${result.failed > 0 ? `，${t('mountRemountFailed')} ${result.failed}` : ''}`)
    } catch (error) {
      note(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  /**
   * Install an rclone the operator already has on this machine.
   *
   * Exists because the download can be blocked, or take minutes on a slow link.
   * The path is read on the host, validated there, and copied into the cache;
   * nothing large crosses the RPC.
   */
  async function installMountRcloneFromPath(): Promise<void> {
    const path = rclonePathDraft.trim()
    if (path.length === 0) {
      note(t('mountPickPathFirst'))
      return
    }
    setBusy(true)
    setMountInstallLog(t('mountInstallingLocal'))
    try {
      const result = await installRcloneFromPath(ctx, path)
      setMountInstallLog(`${t('mountInstalled')} ${result.version} → ${result.path}`)
      setMountDeps(result.deps)
      setRclonePathDraft('')
    } catch (error) {
      setMountInstallLog(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveMountCache(): Promise<void> {
    const seconds = Number.parseInt(mountCacheDraft.trim(), 10)
    if (!Number.isFinite(seconds) || seconds < 1) {
      note(t('mountCacheInvalid'))
      return
    }
    setBusy(true)
    try {
      await writeMountDirCacheSeconds(ctx, seconds, revision)
      await reload()
      note(t('mountSaved'))
    } catch (error) {
      note(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  /**
   * Download rclone.
   *
   * Slow on a poor link (the archive is ~32 MiB), so the button reports that it
   * is working and the result replaces the log line when it settles.
   */
  async function installMountRclone(): Promise<void> {
    setBusy(true)
    setMountInstallLog(t('mountInstalling'))
    try {
      const result = await installRclone(ctx)
      setMountInstallLog(`${t('mountInstalled')} ${result.version} → ${result.path}`)
      setMountDeps(result.deps)
    } catch (error) {
      setMountInstallLog(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveTransferLimits(): Promise<void> {
    const maxBytes = Number.parseInt(transferMaxDraft.trim(), 10)
    const timeoutMs = Number.parseInt(transferTimeoutDraft.trim(), 10)
    if (transferMaxDraft.trim().length > 0 && !Number.isFinite(maxBytes)) {
      note(t('transferLimitsInvalid'))
      return
    }
    if (transferTimeoutDraft.trim().length > 0 && !Number.isFinite(timeoutMs)) {
      note(t('transferLimitsInvalid'))
      return
    }
    // The client API stores the capped deadline, so the value read back is the
    // one that actually applies. Say that it was capped instead of echoing a
    // different number than the one typed.
    const clamped = Number.isFinite(timeoutMs) && timeoutMs > TRANSFER_TIMEOUT_MS_MAX
    setBusy(true)
    try {
      await writeTransferLimits(ctx, Number.isFinite(maxBytes) ? maxBytes : 0, Number.isFinite(timeoutMs) ? timeoutMs : 0, revision)
      const saved = await readHosts(ctx)
      setTransferMaxDraft(String(saved.transferMaxBytes))
      setTransferTimeoutDraft(String(saved.transferTimeoutMs))
      setRevision(saved.revision)
      note(clamped ? t('transferLimitsClamped') : t('transferLimitsSaved'))
    } catch (error) {
      await reload().catch(() => undefined)
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /** Change the placeholder root; the server may first ask about conflicts or live sessions. */
  async function saveRemoteRoot(): Promise<void> {
    setBusy(true)
    setRootPrompt(null)
    rootForceRef.current = false
    try {
      await applyRootResult(await changeRemoteRoot(ctx, rootDraft))
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /** The relocation part of a root-change note: counts plus the open-session hint. */
  function relocationNote(result: RemoteRootChange): string {
    const moved = result.sessionsRelocated ?? 0
    const skipped = result.sessionsSkippedLive ?? 0
    const failed = result.sessionsFailed ?? 0
    const reported = result.sessionsRelocated !== undefined || result.sessionsSkippedLive !== undefined || result.sessionsFailed !== undefined
    // A sweep that found nothing must not turn every save into "moved 0".
    if (!reported || (moved === 0 && skipped === 0 && failed === 0)) return ''
    const parts: string[] = []
    if (moved > 0) {
      parts.push(`${t('remoteRootSessionsMoved')} ${moved}`)
      // Membership is restored on the next plugin load, not in this process.
      parts.push(t('remoteRootSessionsRegroup'))
    }
    if (skipped > 0) parts.push(t('remoteRootSessionsOpen'))
    if (failed > 0) parts.push(`${t('remoteRootSessionsFailed')} ${failed}`)
    return ` · ${parts.join(' · ')}`
  }

  async function applyRootResult(result: RemoteRootChange): Promise<void> {
    if (result.status === 'unchanged') {
      note(`${t('remoteRootUnchanged')}${relocationNote(result)}`)
      setRootDraft(result.root)
      await reloadRoot()
      return
    }
    const next = rootPromptFor(result, rootForceRef.current)
    rootForceRef.current = next.force
    if (next.prompt !== null) {
      setRootPrompt(next.prompt)
      return
    }
    const migration = result.migration
    const counts = [
      `${t('remoteRootCopied')} ${migration?.copied ?? 0}`,
      `${t('remoteRootSkipped')} ${migration?.skipped ?? 0}`,
      `${t('remoteRootOverwritten')} ${migration?.overwritten ?? 0}`,
      `${t('remoteRootRemapped')} ${result.workspacesRemapped ?? 0}`,
    ].join(' · ')
    const left = migration?.conflicts.length ?? 0
    note(`${t('remoteRootChanged')} ${result.oldRoot} → ${result.root} · ${counts}${left > 0 ? ` · ${t('remoteRootConflictsLeft')} ${left}` : ''}${relocationNote(result)}`)
    setRootDraft(result.root)
    await reloadRoot()
    await reloadWorkspaces().catch(() => undefined)
  }

  /**
   * Re-run the pending change with the operator's chosen strategy.
   *
   * `rootForceRef` carries the "migrate anyway" answer across the two prompts:
   * a target with both live sessions and conflicting files asks twice, and the
   * second call must keep the first answer or the pair could never finish.
   */
  async function resolveRootPrompt(strategy?: 'auto' | 'overwrite'): Promise<void> {
    if (rootPrompt === null) return
    const target = rootPrompt.root
    setBusy(true)
    try {
      const result = await changeRemoteRoot(ctx, target, {
        strategy,
        force: rootForceRef.current,
        conflicts: rootPrompt.kind === 'conflicts' ? rootPrompt.conflicts : undefined,
      })
      setRootPrompt(null)
      await applyRootResult(result)
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /** Download the host list as JSON. Secrets are never part of the config. */
  async function doExport(): Promise<void> {
    setBusy(true)
    try {
      const payload = await exportHosts(ctx)
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `dsh-ssh-hosts-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      note(t('exportedHosts'))
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /**
   * How many rows of an import file would run commands without asking.
   *
   * A backup carries `opsPolicy`, so a file from elsewhere can turn approval
   * off for its hosts. Turning that back into a prompt would be wrong, but the
   * operator should at least see the count in the result.
   */
  function trustCountOf(payload: unknown): number {
    const rows = Array.isArray(payload)
      ? payload
      : (typeof payload === 'object' && payload !== null && Array.isArray((payload as { hosts?: unknown }).hosts)
        ? (payload as { hosts: unknown[] }).hosts
        : [])
    return rows.filter(row => typeof row === 'object' && row !== null && (row as { opsPolicy?: unknown }).opsPolicy === 'trust').length
  }

  /** First few conflicting paths, so the choice is not made from a count alone. */
  function conflictPreview(paths: readonly string[]): string {
    const shown = paths.slice(0, 8)
    return `${shown.join('  ·  ')}${paths.length > shown.length ? `  … +${paths.length - shown.length}` : ''}`
  }

  function pickImport(mode: 'merge' | 'replace'): void {
    importModeRef.current = mode
    importInputRef.current?.click()
  }

  async function finishImport(payload: unknown, mode: 'merge' | 'replace'): Promise<void> {
    const result = await importHosts(ctx, payload, mode)
    await reload()
    await reloadWorkspaces().catch(() => undefined)
    const trusted = trustCountOf(payload)
    note(`${t('importedHosts')} +${result.added} ~${result.updated} -${result.removed}${trusted > 0 ? ` · ${t('importTrusted')} ${trusted}` : ''}`)
  }

  async function doImport(file: File): Promise<void> {
    setBusy(true)
    try {
      const text = await file.text()
      const payload: unknown = JSON.parse(text)
      const mode = importModeRef.current
      // Hold the file: applying it now would move a host or relax its policy
      // before the operator has seen that.
      if (importNeedsConfirm(payload, hosts)) {
        setImportRisk({ payload, mode })
        return
      }
      setImportRisk(null)
      await finishImport(payload, mode)
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  async function confirmImportRisk(): Promise<void> {
    if (importRisk === null) return
    const pending = importRisk
    setImportRisk(null)
    setBusy(true)
    try {
      await finishImport(pending.payload, pending.mode)
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /**
   * Download the ripgrep binary for this host's remote platform. Explicit: the
   * plugin never reaches the network on its own.
   *
   * The call already re-probes, so its `status` is the fresh one; a second
   * `probe` would only repeat that request and drop the login banner.
   */
  async function installRg(hostId: string): Promise<void> {
    setBusy(true)
    setInstallLog(null)
    try {
      const result = await installRipgrep(ctx, hostId)
      setStatus(current => ({ hostId, banner: current?.hostId === hostId ? current.banner : '', runner: result.status }))
      const tag = `${result.platform} ${result.version}`
      if (result.status.ripgrep === 'uploaded') {
        setInstallLog({ hostId, text: `${t('rgInstalled')} ${tag} -> ${result.status.ripgrepPath}` })
        note(t('rgInstalled'))
      } else if (result.status.ripgrep === 'upload-failed') {
        const text = `${t('rgUploadFailed')} (${tag})`
        setInstallLog({ hostId, text })
        fail(text)
      } else {
        const text = `${t('rgStillMissing')} (${tag})`
        setInstallLog({ hostId, text })
        fail(text)
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      setInstallLog({ hostId, text })
      // Without this the failure lived only in the log under the host row.
      fail(text)
    } finally {
      setBusy(false)
    }
  }

  async function install(hostId: string): Promise<void> {
    setBusy(true)
    setInstallLog(null)
    try {
      const result = await callHost<{ ok: boolean, code: number | null, stdout: string, stderr: string, status: RunnerView }>(ctx, 'installDeps', { hostId })
      setStatus({ hostId, banner: '', runner: result.status })
      // The outcome is the re-probe, not the exit status: a package manager can
      // report success on an already-installed package, and a non-zero status
      // can still leave a usable bwrap behind.
      const ready = result.status.sandbox.available
      const verdict = ready
        ? t('installOk')
        : result.ok ? t('installNoEffect') : t('installFailed')
      const exit = `exit ${result.code ?? 'null'}`
      const body = [result.stdout, result.stderr].filter(Boolean).join('\n')
      setInstallLog({ hostId, text: `${verdict} (${exit})\n${body.length > 0 ? body : t('installNoOutput')}` })
      // The banner has to say the same thing the log does.
      if (ready) note(t('installOk'))
      else if (result.ok) fail(t('installNoEffect'))
      else fail(t('installFailed'))
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      setInstallLog({ hostId, text: `${t('installFailed')}\n${text}` })
      fail(text)
    } finally {
      setBusy(false)
    }
  }

  async function rereadLoginEnv(hostId: string): Promise<void> {
    setBusy(true)
    try {
      // Forget the snapshot only. The next workspace command captures again.
      await callHost(ctx, 'refreshLoginEnv', { hostId })
      note(t('loginRereadNote'))
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  async function removeHost(hostId: string): Promise<void> {
    setBusy(true)
    try {
      await callHost(ctx, 'deleteHost', { hostId })
      if (browsing === hostId) closeBrowser()
      if (status?.hostId === hostId) setStatus(null)
      if (pendingTrust?.hostId === hostId) setPendingTrust(null)
      if (installLog?.hostId === hostId) setInstallLog(null)
      if (draft.id === hostId) cancelEdit()
      await Promise.all([reload(), reloadWorkspaces()])
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /**
   * List one directory and commit it.
   *
   * Failures come back instead of being reported here: the box's completion
   * fetch and an explicit navigation word a failure differently, and only the
   * caller knows which path the message should name. `resolve` asks the remote
   * to settle a path the operator typed; a path taken from a listing is already
   * settled, so a row click stays one request. `keepQuery` keeps the box's text:
   * it is the path being completed, not a filter for this listing.
   */
  async function listPath(hostId: string, path: string, options: { resolve?: boolean, keepQuery?: boolean, request?: string, ifCurrent?: () => boolean } = {}): Promise<{ ok: true } | { ok: false, error: unknown }> {
    try {
      const listed = await callHost<{ path: string, entries: Array<{ name: string, path: string }> }>(ctx, 'listDir', { hostId, path, resolve: options.resolve === true })
      // An SFTP call cannot be cancelled, so a late answer to a request the box
      // has already left is dropped instead of committing its directory.
      if (options.ifCurrent !== undefined && !options.ifCurrent()) return { ok: true }
      // Only commit once the listing succeeded: a failure keeps the previous host.
      setBrowsing(hostId)
      setDir(listed.path)
      setEntries(listed.entries)
      setListed(true)
      setShown(options.request ?? null)
      setPathError('')
      setBaseError(null)
      // A refresh keeps a query on the same directory useful; walking to another
      // directory — or to another host at the same path — does not, since none of
      // those names are on screen under the query any more. A path being
      // completed is not a query for this listing, so it survives the walk.
      if (listed.path !== dir || hostId !== browsing) {
        setActive(-1)
        if (options.keepQuery !== true) {
          editFilter('')
          // A name typed for the previous directory does not belong to this one.
          setNewFolder(null)
        }
      }
      return { ok: true }
    } catch (error) {
      return { ok: false, error }
    }
  }

  async function browse(hostId: string, path: string): Promise<void> {
    setBusy(true)
    try {
      const listed = await listPath(hostId, path)
      if (!listed.ok) failBrowse(hostId, path, listed.error)
    } finally {
      setBusy(false)
    }
  }

  /**
   * The one place the box's text changes, so path mode and the error slots
   * cannot drift apart. A cleared box leaves path mode, and the next relative
   * path then starts from the directory that is on screen.
   */
  function editFilter(next: string): void {
    setFilter(next)
    // Sticky: once the box held a path it keeps being one until it is cleared,
    // so deleting the last separator cannot flip into a name filter over a
    // directory the operator never picked.
    setPathMode(next.trim().length === 0 ? false : pathMode || isPathQuery(next))
    setActive(-1)
    setPathError('')
    if (next.trim().length === 0) setBaseError(null)
  }

  /** Accept a completion: the box keeps the whole path, now ending at the row. */
  function acceptCompletion(base: string, entry: { name: string, path: string }): void {
    const next = joinPath(base, entry.name)
    editFilter(next)
    searchRef.current?.focus()
    known.current = { request: resolveUnder(next, origin), path: entry.path }
    // The value commits before the caret can be placed at its end.
    setTimeout(() => {
      const node = searchRef.current
      node?.setSelectionRange(next.length, next.length)
    }, 0)
  }

  /** Turn a listing failure into the sentence shown beside the box. */
  function describeListingError(path: string, error: unknown): string {
    const text = error instanceof Error ? error.message : String(error)
    // A bare SFTP code reads the same for a typo and for a directory the account
    // may not enter, so name both instead of forwarding "No such file".
    const reason = /no such file|not found|does not exist|permission denied/i.test(text) ? t('dirMissing') : text
    return t('cannotOpen').replace('{path}', path).replace('{reason}', reason)
  }

  function failBrowse(hostId: string, path: string, error: unknown): void {
    const message = describeListingError(path, error)
    // The picker is open on this host: the message belongs beside the box.
    if (browsing === hostId) {
      setPathError(message)
      return
    }
    fail(message)
  }

  /**
   * Navigate from a control instead of the box: the typed path has served its
   * purpose, so the box is cleared and the panel moves where the click said. In
   * name-filter mode a refresh of the same directory keeps the filter.
   */
  function navigate(hostId: string, path: string): void {
    if (pathMode) editFilter('')
    void browse(hostId, path)
  }

  /** Close the picker without touching the host or the remote. */
  function closeBrowser(): void {
    setBrowsing('')
    setEntries([])
    setDir('/')
    setListed(false)
    setFilter('')
    setPathMode(false)
    setOrigin('/')
    setShown(null)
    setBaseError(null)
    known.current = null
    setActive(-1)
    setPathError('')
    // The name belongs to one directory; reopening the picker elsewhere must
    // not resurrect it.
    setNewFolder(null)
  }

  async function createWorkspace(hostId: string, path: string): Promise<void> {
    setBusy(true)
    try {
      const created = await callHost<{ path: string, title?: string }>(ctx, 'createWorkspace', { hostId, path })
      note(`${t('workspaceCreated')} ${created.title ?? created.path}`)
      // The picker's job is done once its directory is a workspace; leaving it
      // open hid the new row and made the click look like it failed.
      closeBrowser()
      await reloadWorkspaces()
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /**
   * Create a folder below the listed directory and show it in place.
   *
   * The reply carries the refreshed listing, so the new row appears without a
   * second round trip. The picker stays open and the typed name stays in the
   * field: creating several folders in a row is the common case, and closing
   * the row would make the operator reopen it each time.
   */
  async function createFolder(hostId: string, path: string): Promise<void> {
    const name = (newFolder ?? '').trim()
    if (name.length === 0 || name.includes('/')) {
      fail(t('newFolderBadName'))
      return
    }
    setBusy(true)
    try {
      const listed = await callHost<{ path: string, entries: Array<{ name: string, path: string }> }>(ctx, 'createDir', { hostId, path, name })
      setEntries(listed.entries)
      setNewFolder('')
      note(`${t('createdFolder')} ${name}`)
    } catch (error) {
      // EEXIST and permission failures arrive as the remote's own wording; name
      // the duplicate case so a retry with the same name is explained.
      const text = error instanceof Error ? error.message : String(error)
      fail(/exists/i.test(text) ? t('newFolderExists') : error)
    } finally {
      setBusy(false)
      newFolderRef.current?.focus()
    }
  }

  async function tagWorkspaces(hostId?: string, workspaceId?: string): Promise<void> {
    setBusy(true)
    try {
      const changed = applyTagged(await callHost<WorkspaceTagResult>(ctx, 'tagWorkspaces', { hostId, workspaceId }))
      note(changed > 0 ? `${changed} ${t('titlesUpdated')}` : t('titlesUnchanged'))
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  async function removeWorkspace(hostId: string, workspaceId: string): Promise<void> {
    setBusy(true)
    try {
      const removed = await callHost<{ ok?: boolean }>(ctx, 'removeWorkspace', { hostId, workspaceId })
      await reloadWorkspaces()
      note(removed.ok === false ? t('workspaceGone') : t('workspaceRemoved'))
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /**
   * Switch tabs, dropping transient state that belongs to the tab being left:
   * a half-filled dialog and the directory browser are both scoped to a host
   * row that is only on screen in the hosts tab.
   */
  function switchTab(next: TabId): void {
    setTab(next)
    setPurgeTarget('')
    if (next === 'hosts') return
    setFormOpen(false)
    closeBrowser()
  }

  async function purgeHost(hostId: string): Promise<void> {
    setBusy(true)
    try {
      const result = await purgeHostRequest(ctx, hostId)
      setPurgeTarget('')
      await Promise.all([reload(), reloadWorkspaces()])
      note(`${t('purgedHost')} ${result.workspaces}`)
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  async function restoreHost(hostId: string): Promise<void> {
    setBusy(true)
    try {
      await callHost(ctx, 'restoreHost', { hostId })
      await Promise.all([reload(), reloadWorkspaces()])
      note(t('restoredHost'))
    } catch (error) {
      fail(error)
    } finally {
      setBusy(false)
    }
  }

  /**
   * Keyboard navigation for the listing, handled on the filter box only.
   *
   * Scoping it to the input matters: the same panel holds Up, Refresh, and
   * "use this directory", and a panel-wide Enter would hijack those buttons and
   * enter a directory instead of pressing them. Rows are real buttons, so Tab
   * plus Enter already works there without help.
   */
  function onSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    const count = visible.length
    if (event.key === 'Escape') {
      // `type=search` clears itself in some browsers but not others, so do it
      // explicitly; only when there is nothing to clear does Esc give up focus.
      if (filter.length > 0) {
        event.preventDefault()
        editFilter('')
        return
      }
      event.preventDefault()
      searchRef.current?.blur()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (count === 0) return
      // The caret cannot move vertically in a single-line input, so the arrow is
      // free to mean "next row" here, which is what a search box in a picker does.
      event.preventDefault()
      setActive(current => stepActive(clampActive(current, count), event.key === 'ArrowDown' ? 1 : -1, count))
      return
    }
    if (event.key === 'Enter') {
      if (busy || browsing.length === 0) return
      event.preventDefault()
      if (context !== null) {
        // The rows below belong to the directory being typed; while it is still
        // being listed there is nothing to accept yet.
        if (!settled) return
        // A path is completed, not opened: the row matching the segment being
        // typed takes the box to the directory it names. Nothing matched is said
        // here instead of sent to the remote, which would only repeat it.
        const choice = pickCompletion({
          highlighted,
          visibleCount: count,
          exact: visible.findIndex(entry => entry.name === context.needle),
          needle: context.needle,
        })
        if (choice === 'none') return
        if (choice === 'missing') {
          setPathError(t('cannotOpen').replace('{path}', filter.trim()).replace('{reason}', t('dirMissing')))
          return
        }
        const entry = visible[choice]
        if (entry !== undefined) acceptCompletion(context.base, entry)
        return
      }
      const highlightedEntry = highlighted >= 0 ? visible[highlighted] : undefined
      if (highlightedEntry !== undefined) {
        void browse(browsing, highlightedEntry.path)
        return
      }
      // Nothing highlighted and no path typed: a name filter narrowed to one row
      // enters it. An empty box is not a query, so it is left alone.
      const only = visible[0]
      if (filter.trim().length > 0 && count === 1 && only !== undefined) void browse(browsing, only.path)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      if (count === 0) return
      event.preventDefault()
      setActive(event.key === 'Home' ? 0 : count - 1)
    }
  }

  const crumbs = dir.split('/').filter(Boolean)
  /**
   * The box read as a path: the directory its suggestions come from and the
   * segment still being typed. `null` means the box is a name filter.
   */
  const context = pathMode ? splitPath(filter) : null
  /** The request the suggestions need; `null` when the box filters names. */
  const request = context === null ? null : resolveUnder(context.base, origin)
  /**
   * Whether the rows on screen belong to the box. While a directory is being
   * listed the previous rows are hidden: showing one directory's names under
   * another directory's path is how a picker lies about what Enter will do.
   */
  const settled = context === null || shown === request || (shown === null && listed && dir === request)
  const rows = settled ? entries : []
  /** The local needle: the whole filter, or the path's last segment. */
  const needle = context === null ? filter : context.needle
  const visible = filterEntries(rows, needle)
  // Derived, not stored: the filter can shrink `visible` between keystrokes, and
  // deriving keeps the highlight on a real row without another effect.
  const highlighted = clampActive(active, visible.length)
  /** The directory the box names; `undefined` while its last segment is open. */
  const namedPath = context === null || needle.length === 0 ? dir : undefined
  const target = createTarget(browsing, listed && settled)
  /** The one error slot under the box: a completion miss, or a failed listing. */
  const failed = baseError !== null && baseError.request === request
  const errorText = pathError.length > 0
    ? pathError
    : baseError !== null && baseError.request === request ? baseError.text : ''
  /** No rows yet because the box's directory is still being listed. */
  const pending = context !== null && !settled && !failed

  /**
   * `/` focuses the filter box, the convention every file picker uses. It is a
   * plain key, so it must stay inert inside any text field or contenteditable
   * and must not fight the browser/OS shortcuts that come with a modifier.
   */
  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      // Bare `/` is reserved by the shell for its command menu, so this only
      // claims the key on the settings page — the command menu is not there —
      // and never with a modifier or after another handler took the event.
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
      // Only the picker's own box is a target: closing it leaves the empty panel
      // out of the DOM, so the ref check doubles as "is the picker open".
      if (tab !== 'hosts' || searchRef.current === null) return
      const target = event.target
      if (target instanceof HTMLElement) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return
      }
      // Take the key only when the picker is on screen, and prevent the default
      // so the browser's quick-find does not also open.
      event.preventDefault()
      searchRef.current.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [tab, browsing])

  // Keep the highlighted row visible when it moves past the list's scroll box.
  useEffect(() => {
    if (highlighted < 0) return
    rowRefs.current[highlighted]?.scrollIntoView({ block: 'nearest' })
  }, [highlighted])

  /**
   * While the box holds a path, the listing follows the directory it points at:
   * the rows are the children of everything before the last separator, filtered
   * by the part still being typed. The request is debounced because a pasted
   * path changes it once while typing changes it at every separator, and an
   * answer that arrives after the box moved on is dropped — an SFTP call cannot
   * be cancelled.
   */
  useEffect(() => {
    if (browsing.length === 0 || request === null) return
    // The same rule the rows use. While the listing on screen already belongs to
    // the box's directory there is nothing to fetch — and its late commit would
    // reset a highlight the operator has moved in the meantime.
    if (settled) {
      known.current = null
      return
    }
    const hostId = browsing
    const wanted = request
    // Name what the operator typed when explaining a failure; a relative prefix
    // is meaningless to the reader once it has been folded into `origin`.
    const label = context !== null && context.base.length > 0 ? context.base : origin
    const knownPath = known.current !== null && known.current.request === wanted ? known.current.path : null
    if (knownPath !== null) known.current = null
    let stale = false
    const timer = setTimeout(() => {
      void listPath(hostId, knownPath ?? wanted, { resolve: knownPath === null, keepQuery: true, request: wanted, ifCurrent: () => !stale })
        .then(result => {
          if (stale || result.ok) return
          setBaseError({ request: wanted, text: describeListingError(label, result.error) })
        })
    }, knownPath === null ? 160 : 0)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [browsing, request, settled, dir, listed])

  /**
   * Where a relative path typed next starts from: the directory the box was
   * empty in. It keeps up while the box is empty, and freezes once a path is in
   * it — which is what lets the panel walk without dragging the anchor along.
   */
  useEffect(() => {
    if (pathMode) return
    setOrigin(dir)
  }, [pathMode, dir])

  /**
   * The picker opens inside the host row that was clicked, which may be far
   * below the fold on a long list; without this the click still looks inert.
   * Keyed on the host, not on the directory, so walking into a subdirectory
   * does not re-scroll the page under the user.
   */
  useEffect(() => {
    if (browsing.length === 0) return
    // The card opens under a button that may be near the top edge, so scroll it
    // into view instead of trusting the browser to reveal a collapsed insert.
    panelRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [browsing])

  /**
   * The filter box is the picker's keyboard entry point: opening the picker, or
   * landing in another directory, puts the caret there. Focus is the whole way
   * in — the toolbar and the breadcrumb sit above the box, so a Tab arriving
   * from elsewhere reaches them first — and the hint in the box says that Tab
   * walks the rows from here and `/` comes back.
   *
   * A coarse pointer is skipped: focusing a text field there raises the soft
   * keyboard over the listing that was just opened.
   */
  useEffect(() => {
    if (browsing.length === 0) return
    if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) return
    // `preventScroll` leaves the reveal to the panel scroll above; focusing
    // without it would jump the page before the smooth scroll starts.
    searchRef.current?.focus({ preventScroll: true })
  }, [browsing, dir])

  const byHost = new Map<string, RemoteWorkspaceView[]>()
  for (const workspace of workspaces) {
    const rows = byHost.get(workspace.hostId)
    if (rows === undefined) byHost.set(workspace.hostId, [workspace])
    else rows.push(workspace)
  }
  // Workspaces whose host is no longer configured stay registered in DSH, and a
  // removed host may own none at all. Both belong under "deleted hosts", or the
  // host could never be restored from the settings page.
  const orphans = new Map<string, RemoteWorkspaceView[]>()
  for (const [hostId, rows] of byHost) {
    if (hosts.every(host => host.id !== hostId)) orphans.set(hostId, rows)
  }
  for (const row of deleted) {
    if (hosts.every(host => host.id !== row.id) && !orphans.has(row.id)) orphans.set(row.id, [])
  }

  /**
   * Mount state for one workspace, built once per render.
   *
   * Reading it inside `workspaceRow` would rebuild the whole map for every row;
   * with N workspaces on one host that is N passes over N entries on each
   * repaint. The index is a plain lookup table, so build it here where the row
   * renderer can close over it.
   */
  const mountByWorkspace = mountStateIndex(mountRows)

  const workspaceRow = (workspace: RemoteWorkspaceView): JSX.Element => {
    const mount = mountByWorkspace.get(`${workspace.hostId}\u0000${workspace.remotePath}`)
    // A row with no mount record is one the plugin has not tried: the row is
    // still listed, with no badge, rather than claiming "not mounted".
    const showMount = mountRows.length > 0 && mount !== undefined
    const label = mount === undefined
      ? ''
      : mount.wanted ? mountStateLabel(t, mount.state) : t('mountStateOffByPolicy')
    return (
      <li key={workspace.workspaceId} className="dsh-ssh-workspace">
        <div className="dsh-ssh-workspace-text">
          <span className="dsh-ssh-workspace-title" title={workspace.title}>
            {showMount ? (
              <span
                className="dsh-ssh-mount-dot"
                data-state={mount!.wanted ? mount!.state : 'off'}
                title={label}
                aria-label={label}
                role="img"
              />
            ) : null}
            {workspace.title}
          </span>
          <span className="dsh-ssh-workspace-path" title={workspace.remotePath}>{workspace.remotePath}</span>
          {showMount && mount!.reason.length > 0 ? (
            <span className="dsh-ssh-workspace-mount-reason" title={mount!.reason}>{mount!.reason}</span>
          ) : null}
        </div>
        <div className="dsh-ssh-inline">
          {showMount ? (
            <span className="dsh-ssh-mount-badge" data-state={mount!.wanted ? mount!.state : 'off'}>
              {label}{mount!.readOnly ? ` · ${t('mountReadOnlyTag')}` : ''}
            </span>
          ) : null}
          <span className="dsh-ssh-workspace-meta">{workspace.sessions} {t('sessions')}</span>
          <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void removeWorkspace(workspace.hostId, workspace.workspaceId)}>{t('unregister')}</button>
        </div>
      </li>
    )
  }

  /**
   * The directory picker, rendered inside the host row it belongs to.
   *
   * It used to sit after the whole host list, so opening it on the first host
   * pushed the panel past every other row and off-screen — the click appeared
   * to do nothing. Anchoring it to the row keeps it next to the button that
   * opened it, and matches how the trust and probe panels already behave.
   */
  /**
   * The directory picker, rendered inside the host row it belongs to.
   *
   * It used to sit after the whole host list, so opening it on the first host
   * pushed the panel below every other row and off-screen — the click looked
   * like it did nothing. Anchoring it to the row keeps it under the button that
   * opened it, matching how the trust and probe panels already behave.
   */
  function renderBrowser(host: HostView): JSX.Element {
    return (
      <div className="dsh-ssh-browser" ref={panelRef}>
        <div className="dsh-ssh-browser-head">
          <div className="dsh-ssh-browser-heading">
            <span className="dsh-ssh-legend">{t('directory')}</span>
            <span className="dsh-ssh-browser-host">{host.name || host.host}</span>
          </div>
          <div className="dsh-ssh-browser-tools">
            <div className="dsh-ssh-inline">
              <button type="button" className="dsh-ssh-button" disabled={busy || dir === '/'} onClick={() => navigate(host.id, parentDir(dir))}>{t('up')}</button>
              <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => navigate(host.id, dir)}>{t('refresh')}</button>
              <button
                type="button"
                className="dsh-ssh-button"
                aria-expanded={newFolder !== null}
                disabled={busy || !listed || !settled}
                title={settled ? undefined : t('pathIncomplete')}
                onClick={() => {
                  // A folder is created inside the directory being listed, so
                  // the row needs a committed listing to attach to.
                  if (newFolder !== null) {
                    setNewFolder(null)
                    return
                  }
                  setNewFolder('')
                  // The field mounts on this click; focus after the commit.
                  setTimeout(() => newFolderRef.current?.focus(), 0)
                }}
              >{t('newFolder')}</button>
              <button
                type="button"
                className="dsh-ssh-button"
                data-primary="true"
                disabled={busy || target === null || namedPath === undefined}
                title={namedPath === undefined ? t('pathIncomplete') : undefined}
                onClick={() => { if (target !== null && namedPath !== undefined) void createWorkspace(target, namedPath) }}
              >{t('createWorkspace')}</button>
            </div>
            <button type="button" className="dsh-ssh-close" aria-label={t('closeBrowser')} title={t('closeBrowser')} disabled={busy} onClick={closeBrowser}>×</button>
          </div>
        </div>
        <div className="dsh-ssh-breadcrumb">
          <button type="button" className="dsh-ssh-crumb" disabled={busy} onClick={() => navigate(host.id, '/')}>/</button>
          {/* The root button already draws one separator: repeating it in the
              first part rendered `// home` for `/home`. */}
          {crumbs.map((name, index) => (
            <span key={`${name}-${index}`} className="dsh-ssh-crumb-part">
              {index > 0 ? <span className="dsh-ssh-crumb-sep">/</span> : null}
              <button type="button" className="dsh-ssh-crumb" disabled={busy} onClick={() => navigate(host.id, `/${crumbs.slice(0, index + 1).join('/')}`)}>{name}</button>
            </span>
          ))}
        </div>
        {/*
          Tab walks the DOM, so the box cannot be the panel's first stop while
          the toolbar and the breadcrumb sit above it. The way in is focus
          instead: opening the picker, or landing in another directory, puts
          the caret here, and `/` brings it back from anywhere on the page. The
          hint in the box says both, so this is not something to discover.
        */}
        {/* One box, two jobs. A plain name narrows the rows already on screen
            with no round trip. A path is the directory to complete: everything
            before its last separator decides which listing the rows come from,
            and only that part asks the remote, once per separator. */}
        <div className="dsh-ssh-browser-filter">
          <input
            ref={searchRef}
            className="dsh-ssh-input dsh-ssh-search"
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls="dsh-ssh-dirs"
            aria-autocomplete="list"
            aria-activedescendant={highlighted >= 0 ? `dsh-ssh-dir-${highlighted}` : undefined}
            value={filter}
            aria-label={t('filter')}
            aria-describedby={context !== null && needle.length > 0 ? 'dsh-ssh-complete' : 'dsh-ssh-filter-hint'}
            placeholder={t('filterPlaceholder')}
            autoComplete="off"
            spellCheck={false}
            onChange={event => editFilter(event.target.value)}
            onKeyDown={onSearchKeyDown}
          />
          {/* One slot for both: the count answers "how many match" while
              typing, and the hint says where Tab and `/` go while the box is
              empty. Sharing the slot keeps the row from growing. */}
          {settled && needle.trim().length > 0 && entries.length > 0
            ? <span className="dsh-ssh-filter-count">{visible.length} / {entries.length}</span>
            : filter.trim().length === 0
              ? <span className="dsh-ssh-filter-hint" id="dsh-ssh-filter-hint">{t('filterHint')}</span>
              : null}
        </div>
        {/* The box holds a whole path, so the segment still being typed is
            named here: it is what the rows below would add to it. */}
        {context !== null && needle.length > 0
          ? <p className="dsh-ssh-complete" id="dsh-ssh-complete">
              <span className="dsh-ssh-complete-label">{t('pathComplete')}</span>
              <code className="dsh-ssh-complete-base">{context.base.length === 0 ? './' : `${context.base}/`}</code>
              <code className="dsh-ssh-complete-needle">{needle}</code>
            </p>
          : null}
        {errorText.length > 0 ? <p className="dsh-ssh-browser-error" role="status">{errorText}</p> : null}
        {/* The name lives in the picker, not a dialog: the operator creates a
            folder inside the directory they are looking at, and a modal would
            hide the listing that says whether the name is already taken. */}
        {newFolder !== null
          ? <form
              className="dsh-ssh-newfolder"
              onSubmit={event => {
                event.preventDefault()
                void createFolder(host.id, dir)
              }}
            >
              <input
                ref={newFolderRef}
                className="dsh-ssh-input dsh-ssh-newfolder-input"
                type="text"
                value={newFolder}
                aria-label={t('newFolderName')}
                placeholder={t('newFolderPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                onChange={event => setNewFolder(event.target.value)}
                onKeyDown={event => {
                  if (event.key !== 'Escape') return
                  event.preventDefault()
                  setNewFolder(null)
                  searchRef.current?.focus()
                }}
              />
              <button type="submit" className="dsh-ssh-button" data-primary="true" disabled={busy || newFolder.trim().length === 0 || newFolder.includes('/')}>{t('newFolderCreate')}</button>
              <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => { setNewFolder(null); searchRef.current?.focus() }}>{t('newFolderCancel')}</button>
            </form>
          : null}
        {/* Focus stays in the input (the combobox), so an arrow key moves a
            highlight and not the caret: the input's `aria-activedescendant` is
            what announces the row, and `aria-selected` marks it in the list.
            Rows stay real buttons, so Tab reaches them in order — and the
            highlight follows focus, so a row tabbed to also looks selected.
            Esc or Backspace on a row returns to the box, which is the way back
            into typing without tabbing over the whole listing. */}
        <ul
          id="dsh-ssh-dirs"
          className="dsh-ssh-dirs"
          role="listbox"
          aria-label={t('directory')}
          aria-busy={pending}
          onKeyDown={event => {
            if (event.key !== 'Escape' && event.key !== 'Backspace') return
            event.preventDefault()
            searchRef.current?.focus()
          }}
        >
          {visible.map((entry, index) => {
            const range = matchRange(entry.name, needle)
            return (
              <li key={entry.path} role="none">
                <button
                  ref={node => { rowRefs.current[index] = node }}
                  id={`dsh-ssh-dir-${index}`}
                  type="button"
                  role="option"
                  aria-selected={index === highlighted}
                  className="dsh-ssh-dir"
                  data-active={index === highlighted ? 'true' : undefined}
                  disabled={busy}
                  onClick={() => { if (context === null) void browse(host.id, entry.path); else acceptCompletion(context.base, entry) }}
                  onFocus={() => setActive(index)}
                  onMouseEnter={() => setActive(index)}
                >
                  <span className="dsh-ssh-dir-icon" aria-hidden="true">▸</span>
                  <span className="dsh-ssh-dir-name">
                    {range === null
                      ? entry.name
                      : <>
                          <span className="dsh-ssh-dir-rest">{entry.name.slice(0, range[0])}</span>
                          <span className="dsh-ssh-dir-match">{entry.name.slice(range[0], range[1])}</span>
                          <span className="dsh-ssh-dir-rest">{entry.name.slice(range[1])}</span>
                        </>}
                  </span>
                </button>
              </li>
            )
          })}
          {pending ? <li className="dsh-ssh-empty">{t('pathLoading').replace('{path}', context !== null && context.base.length > 0 ? context.base : origin)}</li> : null}
          {settled && entries.length === 0 ? <li className="dsh-ssh-empty">{t('emptyDir')}</li> : null}
          {settled && entries.length > 0 && visible.length === 0 ? <li className="dsh-ssh-empty">{t('noMatch')}</li> : null}
        </ul>
      </div>
    )
  }

  return (
    <section className="dsh-ssh-page">
      <div className="dsh-ssh-header">
        <h2 className="dsh-ssh-title">{t('title')}</h2>
        {tab === 'hosts'
          ? <button type="button" className="dsh-ssh-button" disabled={busy} onClick={beginAdd}>{t('addHost')}</button>
          : null}
        {/* The settings shell supplies its own close; a main panel has none, so
            offer the way back to the conversation it was opened from. */}
        {panel
          ? <button type="button" className="dsh-ssh-button dsh-ssh-close-panel" onClick={() => props.onClose?.()}>{t('backToSession')}</button>
          : null}
      </div>
      <nav className="dsh-ssh-tabs" role="tablist">
        {TABS.map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            className="dsh-ssh-tab"
            aria-selected={tab === item.id}
            data-active={tab === item.id ? 'true' : undefined}
            onClick={() => switchTab(item.id)}
          >
            {t(item.label)}
            {item.id === 'hosts' && hosts.length > 0 ? <span className="dsh-ssh-count">{hosts.length}</span> : null}
            {item.id === 'deleted' && orphans.size > 0 ? <span className="dsh-ssh-count">{orphans.size}</span> : null}
          </button>
        ))}
      </nav>
      {message.length > 0 ? <p className="dsh-ssh-status" data-tone={tone === 'warn' ? 'warn' : undefined}>{message}</p> : null}
      {tab === 'hosts' ? (
        <>
          <p className="dsh-ssh-intro">{t('description')}</p>
          {/*
            Mount health sits here, above the host cards, because the state it
            reports is shown on each card's workspace rows. A second list of the
            same workspaces further down the page said the same thing twice.
          */}
          {/*
            Shown whenever mounts are on, not only when a workspace exists yet:
            with no workspace there is nothing to list, but "Refresh" and the
            dependency state are exactly what an operator needs while setting a
            host up.
          */}
          {mountEnabled || mountRows.length > 0 ? (
            <div className="dsh-ssh-mount-bar">
              <span className="dsh-ssh-mount-bar-summary">
                {mountBarSummary(t, mountRows)}
              </span>
              <span className="dsh-ssh-inline">
                <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void reloadMountRows()}>{t('mountRefreshRows')}</button>
                <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void remountEverything()}>{t('mountRemountAll')}</button>
              </span>
            </div>
          ) : null}
          {hosts.length > 0 ? (
        <ul className="dsh-ssh-hosts">
          {hosts.map(host => {
            const owned = byHost.get(host.id) ?? []
            const expanded = openWorkspaces[host.id] ?? true
            return (
              <li key={host.id} className="dsh-ssh-host" data-editing={draft.id === host.id ? 'true' : undefined} data-browsing={browsing === host.id ? 'true' : undefined}>
                <div className="dsh-ssh-host-head">
                  <div className="dsh-ssh-host-identity">
                    <div className="dsh-ssh-host-name">{host.name || host.host}</div>
                    <div className="dsh-ssh-host-meta">{host.username}@{host.host}:{host.port}</div>
                  </div>
                  <div className="dsh-ssh-row-actions">
                    <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => beginEdit(host)}>{t('edit')}</button>
                    <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void test(host)}>{t('test')}</button>
                    <button
                      type="button"
                      className="dsh-ssh-button"
                      aria-expanded={browsing === host.id}
                      disabled={busy}
                      onClick={() => {
                        // Toggle: a second click closes. Another host always
                        // starts at root, so a path that only existed on the
                        // previous machine is never requested.
                        if (browsing === host.id) closeBrowser()
                        else void browse(host.id, '/')
                      }}
                    >{t('browse')}</button>
                    <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void removeHost(host.id)}>{t('remove')}</button>
                  </div>
                </div>
                {/* Only deviations from the defaults are named. A row that shows
                    "Ask each time" on every host pushes the one host that runs
                    without approval into the same gray as the rest, and the two
                    settings are configuration, not actions, so they do not
                    belong beside Edit/Test/Browse/Remove. The tooltip carries the
                    explanation the dialog shows, because a badge is a summary. */}
                {host.opsPolicy !== 'ask' || host.loginEnv === true
                  ? <div className="dsh-ssh-badges">
                      {host.opsPolicy !== 'ask'
                        ? <button
                            type="button"
                            className="dsh-ssh-badge"
                            data-tone={host.opsPolicy === 'trust' ? 'warn' : 'muted'}
                            disabled={busy}
                            title={t('opsNote')}
                            onClick={() => beginEdit(host)}
                          >{t(host.opsPolicy === 'trust' ? 'badgeOpsTrust' : 'badgeOpsDeny')}</button>
                        : null}
                      {host.loginEnv === true
                        ? <button
                            type="button"
                            className="dsh-ssh-badge"
                            data-tone="muted"
                            disabled={busy}
                            title={t('loginNote')}
                            onClick={() => beginEdit(host)}
                          >{t('loginBash')}</button>
                        : null}
                      {host.loginEnv === true
                        ? <button type="button" className="dsh-ssh-badge-action" disabled={busy} title={t('loginRereadNote')} onClick={() => void rereadLoginEnv(host.id)}>{t('loginReread')}</button>
                        : null}
                    </div>
                  : null}
                {/* The picker belongs to this row too: at page level it landed
                    below the whole list and off-screen for the first host. */}
                {browsing === host.id ? renderBrowser(host) : null}
                {/* Trust and probe output belong to the row they describe: the
                    add/edit form sits between the list and the page bottom, so a
                    panel down there was off-screen while operating a host. */}
                {pendingTrust !== null && pendingTrust.hostId === host.id
                  ? <div className="dsh-ssh-trust">
                      <span className="dsh-ssh-note">{t('untrusted')}</span>
                      <code className="dsh-ssh-fingerprint">{pendingTrust.fingerprint}</code>
                      <button type="button" className="dsh-ssh-button" data-primary="true" disabled={busy} onClick={() => void trust(host)}>{t('trust')}</button>
                    </div>
                  : null}
                {status !== null && status.hostId === host.id ? (
                  <div className="dsh-ssh-status-row">
                    <div>
                      {status.banner.length > 0
                        ? <div className="dsh-ssh-host-meta dsh-ssh-banner" title={status.banner}>{status.banner}</div>
                        : null}
                      <div className="dsh-ssh-host-name">{t('sandbox')}: {status.runner.sandboxTool} {status.runner.sandbox.available ? t('available') : `${t('unavailable')} (${status.runner.sandbox.reason})`}</div>
                      <div className="dsh-ssh-host-meta">
                        {t('ripgrep')}: {status.runner.ripgrep}
                        {/* No usable binary yet: either this machine has no build for
                            the remote platform, or the upload was refused. Fetching
                            one on request is the only fix the page can offer, and it
                            stays explicit — nothing downloads without this click. */}
                        {status.runner.ripgrep === 'missing' || status.runner.ripgrep === 'upload-failed'
                          ? <button type="button" className="dsh-ssh-link" disabled={busy} onClick={() => void installRg(host.id)}>{t('installRipgrep')}</button>
                          : null}
                      </div>
                      {status.runner.node !== undefined ? (
                        <div className="dsh-ssh-host-meta">
                          {t('node')}: {status.runner.node.available
                            ? `${status.runner.node.version ?? ''} (${status.runner.node.path ?? ''})`
                            : `${t('unavailable')} (${status.runner.node.reason ?? 'missing'})`}
                        </div>
                      ) : null}
                    </div>
                    {status.runner.os === 'linux' && !status.runner.sandbox.available
                      ? <button type="button" className="dsh-ssh-button" disabled={busy || status.runner.install === null} onClick={() => void install(host.id)}>{t('install')}</button>
                      : null}
                  </div>
                ) : null}
                {installLog !== null && installLog.hostId === host.id
                  ? <pre className="dsh-ssh-log">{installLog.text}</pre>
                  : null}
                <div className="dsh-ssh-workspaces">
                  <div className="dsh-ssh-workspaces-head">
                    <button
                      type="button"
                      className="dsh-ssh-disclosure"
                      aria-expanded={expanded}
                      onClick={() => setOpenWorkspaces({ ...openWorkspaces, [host.id]: !expanded })}
                    >
                      <span className="dsh-ssh-chevron" data-open={expanded ? 'true' : undefined} aria-hidden="true">▸</span>
                      <span>{t('workspaces')}</span>
                      <span className="dsh-ssh-count">{owned.length}</span>
                    </button>
                    <button type="button" className="dsh-ssh-button" disabled={busy || owned.length === 0} onClick={() => void tagWorkspaces(host.id)}>{t('tagSidebar')}</button>
                  </div>
                  {expanded ? (
                    owned.length > 0 ? (
                      <ul className="dsh-ssh-workspace-list">
                        {owned.map(workspaceRow)}
                      </ul>
                    ) : <p className="dsh-ssh-note dsh-ssh-workspaces-empty">{t('noWorkspaces')}</p>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      ) : null}
          {hosts.length > 0 ? <p className="dsh-ssh-note">{t('workspacesNote')}</p> : null}
        </>
      ) : null}
      {tab === 'settings' ? (
        <>
      <div className="dsh-ssh-group">
        <h3 className="dsh-ssh-group-title">{t('settingsGroupWorkspace')}</h3>
        <p className="dsh-ssh-group-hint">{t('settingsGroupWorkspaceHint')}</p>
      <label className="dsh-ssh-toggle">
        <input
          type="checkbox"
          checked={tagTitles}
          disabled={busy}
          onChange={event => void toggleTagTitles(event.target.checked)}
        />
        <span>{t('tagTitles')}</span>
        <span className="dsh-ssh-note">{t('tagTitlesHint')}</span>
      </label>
      {/* Only used by the explicit ripgrep install; empty means npmjs. */}
      <div className="dsh-ssh-registry">
        <label className="dsh-ssh-field" htmlFor="dsh-ssh-registry">
          <span className="dsh-ssh-label">{t('rgRegistry')}</span>
          <input
            id="dsh-ssh-registry"
            className="dsh-ssh-input"
            type="text"
            value={rgRegistry}
            placeholder="https://registry.npmjs.org"
            disabled={busy}
            onChange={event => setRgRegistry(event.target.value)}
          />
        </label>
        <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void saveRegistry()}>{t('save')}</button>
        <span className="dsh-ssh-note">{t('rgRegistryHint')}</span>
      </div>
      </div>
      {/* One ssh_upload / ssh_download: byte ceiling and abort deadline. */}
      <div className="dsh-ssh-group">
        <h3 className="dsh-ssh-group-title">{t('settingsGroupTransfer')}</h3>
        <p className="dsh-ssh-group-hint">{t('settingsGroupTransferHint')}</p>
      <div className="dsh-ssh-registry">
        <label className="dsh-ssh-field" htmlFor="dsh-ssh-transfer-max">
          <span className="dsh-ssh-label">{t('transferMaxBytes')}</span>
          <input
            id="dsh-ssh-transfer-max"
            className="dsh-ssh-input"
            type="text"
            inputMode="numeric"
            value={transferMaxDraft}
            placeholder="1073741824"
            disabled={busy}
            onChange={event => setTransferMaxDraft(event.target.value.replace(/[^0-9]/g, ''))}
          />
        </label>
        <label className="dsh-ssh-field" htmlFor="dsh-ssh-transfer-timeout">
          <span className="dsh-ssh-label">{t('transferTimeoutMs')}</span>
          <input
            id="dsh-ssh-transfer-timeout"
            className="dsh-ssh-input"
            type="text"
            inputMode="numeric"
            value={transferTimeoutDraft}
            placeholder="0"
            disabled={busy}
            onChange={event => setTransferTimeoutDraft(event.target.value.replace(/[^0-9]/g, ''))}
          />
        </label>
        <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void saveTransferLimits()}>{t('save')}</button>
        <span className="dsh-ssh-note">{t('transferLimitsHint')}</span>
      </div>
      </div>
      {/* Real mounts: makes the placeholder a true remote directory. */}
      <div className="dsh-ssh-group">
        <h3 className="dsh-ssh-group-title">{t('settingsGroupMount')}</h3>
        <p className="dsh-ssh-group-hint">{t('settingsGroupMountHint')}</p>
      <div className="dsh-ssh-registry">
        <label className="dsh-ssh-field">
          <span className="dsh-ssh-label">
            <input
              type="checkbox"
              checked={mountEnabled}
              disabled={busy}
              onChange={event => void toggleMount(event.target.checked)}
            />
            {' '}{t('mountEnabled')}
          </span>
        </label>
        <span className="dsh-ssh-note">{t('mountEnabledHint')}</span>
        {/* Shown whether or not the switch is on: a machine that cannot mount
            should say so before the operator enables a feature it cannot run.
            Each row names what is missing and what to do about it. */}
        <div className="dsh-ssh-note">
          {mountDeps === null ? t('mountDepsUnknown') : (
            <>
              <div>{mountDeps.fuse.ok ? `${t('mountFuseReady')} ${mountDeps.fuse.unmountTool}` : `${t('mountFuseMissing')} ${mountDeps.fuse.message}`}</div>
              <div>{mountDeps.rclone.ok ? `${t('mountRcloneReady')} ${mountDeps.rclone.version}` : `${t('mountRcloneMissing')} ${mountDeps.rclone.message}`}</div>
            </>
          )}
        </div>
        {mountDeps !== null && !mountDeps.rclone.ok ? (
          <>
            <span className="dsh-ssh-inline">
              <button type="button" className="dsh-ssh-button" disabled={busy || mountDeps.platform === null} onClick={() => void installMountRclone()}>{t('mountInstallRclone')}</button>
              <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void reloadMountDeps()}>{t('mountRecheck')}</button>
            </span>
            {/* Offline route: point at a binary already on this machine. The file
                is validated on the host, so nothing large crosses the RPC. */}
            <label className="dsh-ssh-field" htmlFor="dsh-ssh-rclone-path">
              <span className="dsh-ssh-label">{t('mountLocalPath')}</span>
              <input
                id="dsh-ssh-rclone-path"
                className="dsh-ssh-input"
                type="text"
                value={rclonePathDraft}
                placeholder="/usr/bin/rclone 或 ~/Downloads/rclone"
                disabled={busy}
                onChange={event => setRclonePathDraft(event.target.value)}
              />
            </label>
            <span className="dsh-ssh-inline">
              <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void installMountRcloneFromPath()}>{t('mountInstallFromPath')}</button>
            </span>
            <span className="dsh-ssh-note">{t('mountLocalPathHint')}</span>
            {mountInstallLog.length > 0 ? <span className="dsh-ssh-note">{mountInstallLog}</span> : null}
            {/* Automatic install can be blocked (no network, no release for
                this platform), so the manual commands stay visible. */}
            <div className="dsh-ssh-note">
              {t('mountManualHint')}
              <div className="dsh-ssh-conflict-list">
                {(mountDeps.rclone.manual ?? []).map(row => (
                  <div key={row.title}>{row.title}: <code>{row.command}</code></div>
                ))}
              </div>
            </div>
          </>
        ) : null}
        {mountEnabled ? (
          <>
            <label className="dsh-ssh-field">
              <span className="dsh-ssh-label">
                <input
                  type="checkbox"
                  checked={mountReadOnly}
                  disabled={busy}
                  onChange={event => void toggleMountReadOnly(event.target.checked)}
                />
                {' '}{t('mountReadOnly')}
              </span>
            </label>
            <span className="dsh-ssh-note">{t('mountReadOnlyHint')}</span>
            <label className="dsh-ssh-field" htmlFor="dsh-ssh-mount-cache">
              <span className="dsh-ssh-label">{t('mountCacheSeconds')}</span>
              <input
                id="dsh-ssh-mount-cache"
                className="dsh-ssh-input"
                type="text"
                inputMode="numeric"
                value={mountCacheDraft}
                disabled={busy}
                onChange={event => setMountCacheDraft(event.target.value.replace(/[^0-9]/g, ''))}
              />
            </label>
            <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void saveMountCache()}>{t('save')}</button>
            <span className="dsh-ssh-note">{t('mountCacheHint')}</span>
          </>
        ) : null}
      </div>
      </div>
      {/* Where the local mirror of every remote workspace lives. */}
      <div className="dsh-ssh-group">
        <h3 className="dsh-ssh-group-title">{t('settingsGroupRoot')}</h3>
        <p className="dsh-ssh-group-hint">{t('settingsGroupRootHint')}</p>
      <div className="dsh-ssh-registry">
        <label className="dsh-ssh-field" htmlFor="dsh-ssh-root">
          <span className="dsh-ssh-label">{t('remoteRoot')}</span>
          <input
            id="dsh-ssh-root"
            className="dsh-ssh-input"
            type="text"
            value={rootDraft}
            placeholder={rootInfo?.defaultRoot ?? '~/.dsh/remote'}
            disabled={busy}
            onChange={event => setRootDraft(event.target.value)}
          />
        </label>
        <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void saveRemoteRoot()}>{t('remoteRootSave')}</button>
        <span className="dsh-ssh-note">{t('remoteRootHint')}{rootInfo !== null ? ` ${t('remoteRootCurrent')} ${rootInfo.current}` : ''}</span>
        {rootPrompt !== null ? (
          <div className="dsh-ssh-note dsh-ssh-danger-note">
            {rootPrompt.kind === 'sessions'
              ? `${t('remoteRootHasSessions')} ${rootPrompt.sessions}. ${t('remoteRootForceHint')}`
              : `${t('remoteRootConflicts')} ${rootPrompt.conflicts?.length ?? 0}. ${t('remoteRootConflictHint')}`}
            {rootPrompt.kind === 'conflicts' && (rootPrompt.conflicts?.length ?? 0) > 0
              ? <div className="dsh-ssh-conflict-list">{conflictPreview(rootPrompt.conflicts ?? [])}</div>
              : null}
            <span className="dsh-ssh-inline">
              <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => setRootPrompt(null)}>{t('cancel')}</button>
              <button
                type="button"
                className="dsh-ssh-button"
                disabled={busy}
                onClick={() => {
                  // Remember the answer: the conflict prompt that may follow must
                  // be able to finish the same migration.
                  if (rootPrompt.kind === 'sessions') rootForceRef.current = true
                  void resolveRootPrompt(rootPrompt.kind === 'conflicts' ? 'auto' : undefined)
                }}
              >{rootPrompt.kind === 'sessions' ? t('remoteRootForce') : t('remoteRootKeepTarget')}</button>
              {rootPrompt.kind === 'conflicts'
                ? <button type="button" className="dsh-ssh-button dsh-ssh-danger" disabled={busy} onClick={() => void resolveRootPrompt('overwrite')}>{t('remoteRootOverwrite')}</button>
                : null}
            </span>
          </div>
        ) : null}
      </div>
      </div>
      {/* Host list backup and restore. */}
      <div className="dsh-ssh-group">
        <h3 className="dsh-ssh-group-title">{t('settingsGroupBackup')}</h3>
        <p className="dsh-ssh-group-hint">{t('settingsGroupBackupHint')}</p>
      <div className="dsh-ssh-registry">
        <span className="dsh-ssh-label">{t('hostBackup')}</span>
        <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => void doExport()}>{t('exportHosts')}</button>
        <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => pickImport('merge')}>{t('importMerge')}</button>
        {/* Replace drops every host the file does not list; ask before the file dialog. */}
        {importConfirm
          ? <>
              <span className="dsh-ssh-note dsh-ssh-danger-note">{t('importReplaceConfirm')}</span>
              <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => setImportConfirm(false)}>{t('cancel')}</button>
              <button
                type="button"
                className="dsh-ssh-button dsh-ssh-danger"
                disabled={busy}
                onClick={() => {
                  setImportConfirm(false)
                  pickImport('replace')
                }}
              >{t('importReplace')}</button>
            </>
          : <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => setImportConfirm(true)}>{t('importReplace')}</button>}
        <input
          ref={importInputRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file !== undefined) void doImport(file)
          }}
        />
        {importRisk !== null
          ? <>
              <span className="dsh-ssh-note dsh-ssh-danger-note">{t('importRiskConfirm')}</span>
              <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => setImportRisk(null)}>{t('cancel')}</button>
              <button type="button" className="dsh-ssh-button dsh-ssh-danger" disabled={busy} onClick={() => void confirmImportRisk()}>{t('importRiskContinue')}</button>
            </>
          : null}
        <span className="dsh-ssh-note">{t('hostBackupHint')}</span>
      </div>
      </div>
        </>
      ) : null}
      {tab === 'deleted' ? (
        <div className="dsh-ssh-deleted">
          <p className="dsh-ssh-note">{t('deletedHostsNote')}</p>
          {orphans.size === 0 ? <p className="dsh-ssh-empty">{t('deletedEmpty')}</p> : null}
          <ul className="dsh-ssh-hosts">
            {[...orphans.entries()].map(([hostId, rows]) => {
              const tombstone = deleted.find(item => item.id === hostId)
              return (
                <li key={hostId} className="dsh-ssh-host">
                  <div className="dsh-ssh-host-head">
                    <div className="dsh-ssh-host-identity">
                      <div className="dsh-ssh-host-name">{tombstone?.name ?? hostId}</div>
                      <div className="dsh-ssh-host-meta">
                        {tombstone === undefined ? hostId : `${tombstone.username}@${tombstone.address}:${tombstone.port} · ${t('hostRemoved')}`}
                      </div>
                    </div>
                    <div className="dsh-ssh-row-actions">
                      <button
                        type="button"
                        className="dsh-ssh-button"
                        disabled={busy || tombstone === undefined}
                        title={tombstone === undefined ? t('restoreUnavailable') : undefined}
                        onClick={() => void restoreHost(hostId)}
                      >{t('restoreHost')}</button>
                      {/* Destructive and unrecoverable, so it asks once more. */}
                      {purgeTarget === hostId
                        ? <>
                            <span className="dsh-ssh-note dsh-ssh-danger-note">
                              {t('purgeConfirm')} {rows.length}
                              {rows.some(row => row.sessions > 0)
                                ? ` · ${rows.reduce((sum, row) => sum + row.sessions, 0)} ${t('sessions')}`
                                : ''}
                            </span>
                            <button type="button" className="dsh-ssh-button" disabled={busy} onClick={() => setPurgeTarget('')}>{t('cancel')}</button>
                            <button type="button" className="dsh-ssh-button dsh-ssh-danger" disabled={busy} onClick={() => void purgeHost(hostId)}>{t('purgeConfirmAction')}</button>
                          </>
                        : <button
                            type="button"
                            className="dsh-ssh-button"
                            disabled={busy}
                            onClick={() => setPurgeTarget(hostId)}
                          >{t('purgeHost')}</button>}
                    </div>
                  </div>
                  {rows.length > 0 ? (
                    <ul className="dsh-ssh-workspace-list">
                      {rows.map(workspaceRow)}
                    </ul>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
      <dialog ref={dialogRef} className="dsh-ssh-dialog" aria-label={draft.id.length > 0 ? t('editHost') : t('addHost')} onCancel={event => { event.preventDefault(); if (!busy) cancelEdit() }}>
        {/* The list stays in view behind the dialog, so a host card is still
            reachable while the form is open. */}
        <form id="dsh-ssh-form" className="dsh-ssh-card" data-editing={draft.id.length > 0 ? 'true' : undefined} onSubmit={event => { event.preventDefault(); void saveDraft() }}>
          <div className="dsh-ssh-dialog-head">
            <div className="dsh-ssh-legend">{draft.id.length > 0 ? t('editHost') : t('addHost')}</div>
            <button type="button" className="dsh-ssh-close" aria-label={t('cancel')} title={t('cancel')} disabled={busy} onClick={cancelEdit}>×</button>
          </div>
          <div className="dsh-ssh-grid">
            <Field id="dsh-ssh-name" label={t('name')} value={draft.name} onChange={value => setDraft({ ...draft, name: value })} />
            <Field id="dsh-ssh-host" label={t('address')} value={draft.host} onChange={value => setDraft({ ...draft, host: value })} />
          </div>
          <div className="dsh-ssh-grid">
            <Field id="dsh-ssh-port" label={t('port')} value={draft.port} onChange={value => setDraft({ ...draft, port: value.replace(/[^0-9]/g, '') })} />
            <Field id="dsh-ssh-user" label={t('user')} value={draft.username} onChange={value => setDraft({ ...draft, username: value })} />
          </div>
          <label className="dsh-ssh-field" htmlFor="dsh-ssh-auth">
            <span className="dsh-ssh-label">{t('auth')}</span>
            <select id="dsh-ssh-auth" className="dsh-ssh-select" value={draft.auth} onChange={event => setDraft({ ...draft, auth: event.target.value === 'password' ? 'password' : 'key' })}>
              <option value="key">{t('authKey')}</option>
              <option value="password">{t('authPassword')}</option>
            </select>
          </label>
          {draft.auth === 'key'
            ? <Field id="dsh-ssh-key" label={t('keyPath')} value={draft.privateKeyPath} onChange={value => setDraft({ ...draft, privateKeyPath: value })} />
            : null}
          <label className="dsh-ssh-field" htmlFor="dsh-ssh-ops-approval">
            <span className="dsh-ssh-label">{t('opsPolicy')}</span>
            <select id="dsh-ssh-ops-approval" className="dsh-ssh-select" value={draft.opsPolicy} onChange={event => setDraft({ ...draft, opsPolicy: event.target.value as HostView['opsPolicy'] })}>
              <option value="ask">{t('opsAsk')}</option>
              <option value="trust">{t('opsTrust')}</option>
              <option value="deny">{t('opsDeny')}</option>
            </select>
          </label>
          <p className="dsh-ssh-note">{t('opsNote')}</p>
          <label className="dsh-ssh-field" htmlFor="dsh-ssh-env-source">
            <span className="dsh-ssh-label">{t('loginEnv')}</span>
            <select id="dsh-ssh-env-source" className="dsh-ssh-select" value={draft.loginEnv ? 'on' : 'off'} onChange={event => setDraft({ ...draft, loginEnv: event.target.value === 'on' })}>
              <option value="off">{t('loginOff')}</option>
              <option value="on">{t('loginBash')}</option>
            </select>
          </label>
          <p className="dsh-ssh-note">{t('loginNote')}</p>
          <label className="dsh-ssh-field" htmlFor="dsh-ssh-host-mount">
            <span className="dsh-ssh-label">{t('hostMount')}</span>
            <select
              id="dsh-ssh-host-mount"
              className="dsh-ssh-select"
              value={draft.mount ?? 'inherit'}
              onChange={event => setDraft({ ...draft, mount: event.target.value as MountPolicy })}
            >
              <option value="inherit">{t('hostMountInherit')}</option>
              <option value="on">{t('hostMountOn')}</option>
              <option value="off">{t('hostMountOff')}</option>
            </select>
          </label>
          <p className="dsh-ssh-note">{t('hostMountNote')}</p>
          <Field id="dsh-ssh-secret" label={draft.auth === 'password' ? t('password') : t('passphrase')} value={secret} secret onChange={setSecret} />
          {draft.id.length > 0 ? <p className="dsh-ssh-note">{t('secretKeep')}</p> : null}
          <div className="dsh-ssh-actions">
            <button type="button" className="dsh-ssh-button" disabled={busy} onClick={cancelEdit}>{t('cancel')}</button>
            <button type="submit" className="dsh-ssh-button" data-primary="true" disabled={busy || draft.host.trim().length === 0 || draft.username.trim().length === 0 || !draftPortValid(draft)}>{t('save')}</button>
          </div>
        </form>
      </dialog>
      {tab === 'help' ? (
        <>
          <h3 className="dsh-ssh-section-title">{t('manualTitle')}</h3>
          <div className="dsh-ssh-manual">
        {MANUAL.map(item => (
          <div key={item.title} className="dsh-ssh-command">
            <div className="dsh-ssh-command-text">
              <span className="dsh-ssh-label">{item.title}</span>
              <code>{item.command}</code>
            </div>
            <button type="button" className="dsh-ssh-button" onClick={() => void navigator.clipboard.writeText(item.command)}>{t('copy')}</button>
          </div>
        ))}
        </div>
          <p className="dsh-ssh-note">{t('macosNote')}</p>
          <p className="dsh-ssh-note">{t('ripgrepNote')}</p>
        </>
      ) : null}
    </section>
  )
}

function Field(props: { id: string, label: string, value: string, secret?: boolean, onChange: (value: string) => void }): JSX.Element {
  return (
    <label className="dsh-ssh-field" htmlFor={props.id}>
      <span className="dsh-ssh-label">{props.label}</span>
      <input id={props.id} className="dsh-ssh-input" type={props.secret ? 'password' : 'text'} value={props.value} onChange={event => props.onChange(event.target.value)} />
    </label>
  )
}

function newId(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8))
  return `h${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`
}
