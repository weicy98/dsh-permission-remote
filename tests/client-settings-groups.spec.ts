import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

/**
 * The settings tab is drawn as titled groups.
 *
 * It had grown to five unrelated blocks stacked with no headings, which made
 * "which field belongs to what" unreadable. There is no DOM here, so these
 * assertions pin what the source states: one group per block, each with its own
 * title key, and the groups are siblings rather than nested.
 */
const JSX = readFileSync(new URL('../src/client/index.tsx', import.meta.url), 'utf8')
const ZHS = readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8')
const ENS = readFileSync(new URL('../locale/en.json', import.meta.url), 'utf8')
const CSS = readFileSync(new URL('../src/client/styles.ts', import.meta.url), 'utf8')

/** The settings tab body, from its conditional to the next tab's. */
function settingsTab(): string {
  const start = JSX.indexOf("{tab === 'settings' ? (")
  assert.notEqual(start, -1, 'the settings tab is missing')
  const end = JSX.indexOf("{tab === 'deleted' ? (", start)
  assert.notEqual(end, -1, 'the settings tab must end before the deleted tab')
  return JSX.slice(start, end)
}

test('settings: every block sits in a titled group', () => {
  const body = settingsTab()
  const groups = body.split('className="dsh-ssh-group"').length - 1
  const titles = body.split('className="dsh-ssh-group-title"').length - 1
  assert.equal(groups, 5, 'the tab has five blocks to separate')
  // One heading per group; a heading without a group would float.
  assert.equal(titles, groups, 'each group carries exactly one title')
})

test('settings: each group states what it affects', () => {
  const body = settingsTab()
  const hints = body.split('className="dsh-ssh-group-hint"').length - 1
  assert.equal(hints, 5, 'a group with no hint leaves the reader guessing')
})

test('settings: the group titles are translated, not hard-coded', () => {
  const body = settingsTab()
  const keys = [...body.matchAll(/t\('(settingsGroup[A-Za-z]+)'\)/g)].map(match => match[1]!)
  assert.ok(keys.length >= 10, `expected title and hint keys, saw ${keys.length}`)
  for (const key of new Set(keys)) {
    assert.ok(ZHS.includes(`"${key}"`), `zh.json is missing ${key}`)
    assert.ok(ENS.includes(`"${key}"`), `en.json is missing ${key}`)
  }
})

test('settings: every group is closed at the right depth', () => {
  const body = settingsTab()
  // Counting `</div>` is useless here: the tab is full of them. Track depth as
  // the tags are read and require each group to close at the depth it opened,
  // so a group that swallowed the next block (or lost its closer) is caught.
  const stack: boolean[] = []
  const groups: Array<{ openedAt: number, closedAt?: number }> = []
  for (const match of body.matchAll(/<(\/?)div\b[^>]*?(\/?)>/g)) {
    if (match[2] === '/') continue
    if (match[1] === '/') {
      const wasGroup = stack.pop()
      if (wasGroup === true) groups.at(-1)!.closedAt = stack.length
      continue
    }
    const isGroup = match[0].includes('className="dsh-ssh-group"')
    if (isGroup) groups.push({ openedAt: stack.length })
    stack.push(isGroup)
  }
  assert.equal(groups.length, 5, 'five groups')
  for (const group of groups) {
    assert.notEqual(group.closedAt, undefined, 'every group must close')
    assert.equal(group.closedAt, group.openedAt, 'a group must close at the depth it opened')
  }
  assert.equal(stack.length, 0, 'the tab body must be balanced')
})

test('settings: a group is visually separated, and the first one is not', () => {
  assert.ok(CSS.includes('.dsh-ssh-group {'), 'the group style is missing')
  assert.ok(CSS.includes('.dsh-ssh-group:first-child'), 'the first group must not get a leading rule')
  // A rule above the first group would read as a stray line under the heading.
  const firstChild = CSS.slice(CSS.indexOf('.dsh-ssh-group:first-child'))
  assert.ok(firstChild.slice(0, 120).includes('border-top: 0'), 'the first group has no divider')
})

// ---------------------------------------------------------------------------
// Mount state lives on the workspace rows the host card already shows.
//
// It used to be a second list at the bottom of the tab, repeating every
// workspace the host card had just listed. These pin the merged design.
// ---------------------------------------------------------------------------

test('mount state: no second list of workspaces', () => {
  // The tab must not render its own workspace list any more.
  assert.ok(!JSX.includes('dsh-ssh-mount-list'), 'the duplicate list is gone')
  assert.ok(!JSX.includes('dsh-ssh-mount-groups'), 'and its grouping wrapper')
  // The per-workspace rows come from the host card, which is the one place a
  // workspace is listed.
  assert.ok(JSX.includes('const workspaceRow = (workspace: RemoteWorkspaceView)'), 'the host card row is the surface')
})

test('mount state: shown on the existing workspace row', () => {
  const row = JSX.slice(JSX.indexOf('const workspaceRow = (workspace'))
  const body = row.slice(0, row.indexOf('  )\n  }') + 6)
  // A dot beside the title for scanning, and a badge in the action column for
  // the exact state.
  assert.ok(body.includes('dsh-ssh-mount-dot'), 'the row carries a state dot')
  assert.ok(body.includes('dsh-ssh-mount-badge'), 'and a readable badge')
  // A failure explains itself on the row, collapsed to one line.
  assert.ok(body.includes('dsh-ssh-workspace-mount-reason'), 'the reason rides the row')
})

test('mount state: a row with no record shows no badge', () => {
  const row = JSX.slice(JSX.indexOf('const workspaceRow = (workspace'))
  const body = row.slice(0, row.indexOf('  )\n  }') + 6)
  // The plugin may have never tried this workspace; claiming "not mounted" would
  // be a guess. The badge is conditional on a record being present.
  assert.ok(body.includes('mountRows.length > 0 && mount !== undefined'), 'no record means no badge')
  assert.ok(body.includes('showMount ?'), 'and the badge is conditional')
})

test('mount state: one summary bar above the host cards', () => {
  const body = JSX.slice(JSX.indexOf("{tab === 'hosts' ? ("), JSX.indexOf("{tab === 'deleted' ? ("))
  assert.ok(body.includes('dsh-ssh-mount-bar'), 'the summary bar is on the hosts tab')
  assert.ok(body.includes('mountBarSummary(t, mountRows)'), 'it summarises every workspace')
  // It carries the two actions that used to sit under the duplicate list.
  assert.ok(body.includes('mountRefreshRows'), 'refresh stays reachable')
  assert.ok(body.includes('mountRemountAll'), 'so does remount-all')
  // The bar is above the host list, not below it.
  assert.ok(body.indexOf('dsh-ssh-mount-bar') < body.indexOf('className="dsh-ssh-hosts"'), 'above the cards')
})

test('mount state: the summary counts every workspace that is not up', () => {
  const source = JSX.slice(JSX.indexOf('function mountBarSummary'))
  const body = source.slice(0, source.indexOf('\n}\n') + 3)
  // Counting only `state === 'failed'` reported "0/1 已挂载" for a workspace that
  // simply never came up, with no hint that anything needed attention. Every
  // wanted-but-not-mounted row counts now.
  assert.ok(body.includes('wanted.length - mounted'), 'pending is derived from wanted minus mounted')
  assert.ok(!body.includes("state === 'failed'"), 'a single failed state is not the gate')
  assert.ok(body.includes("t('mountBarPending')"), 'the summary names what needs attention')
  // Nothing wanted by policy is its own message, not "0/0".
  assert.ok(body.includes('wanted.length === 0'), 'an all-off host does not read as a zero count')
})

test('mount state: the summary arithmetic is right', () => {
  // The helper is EXECUTED from the source, not re-implemented here. A copy in
  // the test only proves the copy is consistent, so breaking the production
  // helper still passed. The client module needs a browser to import, so the
  // function body is evaluated directly.
  const source = JSX.slice(JSX.indexOf('export function mountBarSummary'))
  const body = source.slice(0, source.indexOf('\n}\n') + 3)
  assert.ok(body.includes('wanted.length - mounted'), 'the evaluated helper is the real one')
  // The body carries TypeScript annotations, so strip them before evaluating it
  // as JavaScript. `test-gate.mjs` runs these specs with type transform on, but
  // `new Function` needs plain JS.
  // `stripTypeScriptTypes` expects a module-level declaration, so the `export`
  // stays and the result is evaluated with the export stripped afterwards.
  const plain = stripTypeScriptTypes(body, { mode: 'strip' })
  const factory = new Function(`${plain.replace('export function', 'return function')}`)()
  const t = (key: string): string => key
  const summarise = (rows: ReadonlyArray<{ wanted: boolean, state: string }>): string => factory(t, rows)

  assert.match(summarise([{ wanted: true, state: 'absent' }]), /mountBarPending 1 · 0\/1/, 'a never-mounted row still counts')
  assert.match(summarise([{ wanted: true, state: 'mounting' }]), /mountBarPending 1 · 0\/1/, 'a mounting row counts too')
  assert.match(summarise([{ wanted: true, state: 'failed' }]), /mountBarPending 1 · 0\/1/)
  assert.match(summarise([{ wanted: true, state: 'mounted' }, { wanted: true, state: 'mounted' }]), /^2\/2/)
  assert.match(summarise([{ wanted: true, state: 'mounted' }, { wanted: true, state: 'failed' }]), /mountBarPending 1 · 1\/2/)
  assert.equal(summarise([{ wanted: false, state: 'absent' }]), 'mountStateOffByPolicy', 'all-off is not 0/0')
  assert.equal(summarise([]), 'mountStateOffByPolicy')
})

test('mount state: the badge and dot are toned by state', () => {
  for (const state of ['mounted', 'failed']) {
    assert.ok(CSS.includes(`.dsh-ssh-mount-dot[data-state='${state}']`), `${state} dot colour`)
    assert.ok(CSS.includes(`.dsh-ssh-mount-badge[data-state='${state}']`), `${state} badge colour`)
  }
})

test('mount state: the row reason is one ellipsised line, full text on hover', () => {
  const head = CSS.slice(CSS.indexOf('.dsh-ssh-workspace-mount-reason {'))
  const rule = head.slice(0, head.indexOf('}') + 1)
  assert.ok(rule.includes('white-space: nowrap'), 'one line')
  assert.ok(rule.includes('text-overflow: ellipsis'), 'clipped, not wrapped')
  // The full text is the title attribute, set in the row.
  const row = JSX.slice(JSX.indexOf('const workspaceRow = (workspace'))
  assert.ok(row.slice(0, 2000).includes('title={mount!.reason}'), 'hover shows the whole reason')
})

test('mount state: reads only theme variables the theme defines', () => {
  const block = CSS.slice(CSS.indexOf('.dsh-ssh-mount-bar'), CSS.indexOf('.dsh-ssh-workspace-mount-reason'))
  const used = new Set([...block.matchAll(/var\((--dsw-[a-z0-9-]+)/g)].map(m => m[1] ?? ''))
  const allow = readFileSync(new URL('./styles.spec.ts', import.meta.url), 'utf8')
  for (const name of used) assert.ok(allow.includes(`'${name}'`), `--${name} is not in the theme allowlist`)
})
