/**
 * Real DSH registry behavior the shell surface depends on.
 *
 * The hand-written agent in shell-install.spec.ts can be made to agree with
 * a wrong story about prompts. This file starts SystemPrompt and ToolRuntime,
 * mounts a preset scope the way an agent preset does, and runs `apply`.
 * No SSH server: the working directory is a fake and the pool is never dialed.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { createScope, scopeOf, scopeTarget, type Scope } from '@deepseek-ai/dsh-scope'
import { SystemPrompt, renderPrompt, renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
import { ToolRuntime, defineTool } from '@deepseek-ai/dsh-tools'
import { apply } from '../src/index.ts'
import { mapRemoteToLocal } from '../src/router.ts'
import { isUnknownRestrictError } from '../src/shell-surface.ts'

/**
 * 0.2.2 replaced the tools row's `mode` field with executor plugins, and 0.2.3
 * replaced those executors with root tool registries (`setRoot`). The fixture
 * picks its shape at runtime: mount the registry packages when they exist,
 * fall back to the executor packages, and finally to the 0.2.1 `presentAs`
 * call. The specifiers are variables on purpose — the packages do not exist in
 * an older dependency tree, and a literal import would fail to typecheck there.
 */
const NATIVE_REGISTRY_MODULE = '@deepseek-ai/dsh-tool-registry-native'
const PTC_REGISTRY_MODULE = '@deepseek-ai/dsh-tool-registry-ptc'
const NATIVE_EXECUTOR_MODULE = '@deepseek-ai/dsh-tool-executor-native'
const PTC_EXECUTOR_MODULE = '@deepseek-ai/dsh-tool-executor-ptc'

const nativeRegistry = await import(NATIVE_REGISTRY_MODULE).catch(() => undefined)
const ptcRegistry = await import(PTC_REGISTRY_MODULE).catch(() => undefined)
const nativeExecutor = nativeRegistry ?? await import(NATIVE_EXECUTOR_MODULE).catch(() => undefined)
const ptcExecutor = ptcRegistry ?? await import(PTC_EXECUTOR_MODULE).catch(() => undefined)

const remoteCwd = mapRemoteToLocal('host1', '/srv/app')!
const localCwd = '/tmp/local-project'
const OFFICIAL_PWSH = 'Non-zero exits are reported as `[exit code: N]` markers; investigate failures before moving on. On Windows a killed process settles as `[exit code: 1]` without a signal marker; treat a bare exit 1 after an interruption as a termination, not a command failure.'
const OFFICIAL_BASH = 'Check the [exit code: N] marker on every bash result; investigate failures before moving on.'

interface HostAgent {
  session: { id: string, header: { cwd: string } }
  ctx: Context
}

function windowsShell(name: string) {
  return defineTool({
    name,
    description: `${name} shell`,
    parameters: {
      command: { type: 'string', description: 'Command', required: true },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string' } },
      },
      render: () => [{ type: 'text', text: '' }],
    },
    async execute() {
      return { text: name }
    },
  })
}

async function injected(scope: Scope): Promise<Context> {
  let ready: Context | undefined
  await scope.ctx.inject(['systemPrompt', 'tools'], (child: Context) => {
    ready = child
  })
  if (ready === undefined) throw new Error('scoped context did not start')
  return ready
}

/**
 * Select the PTC presentation for one agent's scope.
 *
 * 0.2.2 selects it by mounting the executor on that scope; 0.2.1 declared it
 * with `tools.presentAs('ptc')`. The cast keeps this file typechecking against
 * either dependency tree.
 */
async function presentPtc(agent: HostAgent): Promise<{ bindings(scope?: unknown): ReadonlyArray<{ name: string }> } | undefined> {
  // 0.2.3: the PTC root registry keeps its program bindings off the entry list,
  // so `getAll()` under it can only ever show `run_code`. Building the registry
  // here hands the caller the object that can actually name the bindings.
  const Ptc = (ptcRegistry as { PtcToolRegistry?: new (ctx: Context, options: { name: string }) => {
    mountRoot(): () => void
    bindings(scope?: unknown): ReadonlyArray<{ name: string }>
  } } | undefined)?.PtcToolRegistry
  if (Ptc !== undefined) {
    const registry = new Ptc(agent.ctx, { name: 'run_code' })
    registry.mountRoot()
    return registry
  }
  if (ptcExecutor !== undefined) {
    await agent.ctx.plugin(ptcExecutor)
    return undefined
  }
  const tools = agent.ctx.tools as unknown as { presentAs?(mode: string): void }
  if (typeof tools.presentAs !== 'function') throw new Error('no PTC presentation available on this host')
  tools.presentAs('ptc')
  return undefined
}

async function boot() {
  const ctx = new Context()
  // DSH 0.2.3 chain: ToolRuntime injects `systemPrompt`, which injects
  // `sessionProjections`. Without this stub neither plugin activates and every
  // scoped context below fails to start.
  ctx.provide('sessionProjections', { register: () => () => undefined, get: () => undefined })
  await ctx.plugin(SystemPrompt, {
    includeHarnessIdentity: false,
    includeRuntimeContext: false,
    personaPrefix: '',
    personaSuffix: '',
  })
  // The tools service registers the prompt's tool provider, and that provider
  // resolves through the scope's executor. 0.2.2 removed the row-level `mode`
  // (its schema is `z.never()`), so the executor plugin is required there;
  // 0.2.1 defaults to `native` and has no executor package to mount.
  await ctx.plugin(ToolRuntime)
  if (nativeExecutor !== undefined) await ctx.plugin(nativeExecutor)
  ctx.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body' })
  ctx.provide('settings', { configure: () => () => undefined, describe: () => [], update: async () => undefined })
  ctx.provide('workspaceRegistry', { list: () => [] })
  const directories = new Map<string, string>()
  ctx.provide('workingDirectory', {
    get(session: { id?: string, header?: { cwd?: string } }) {
      if (session.id !== undefined && directories.has(session.id)) return directories.get(session.id)
      return session.header?.cwd
    },
  })
  apply(ctx, { hosts: [], maxConnections: 4, tagWorkspaceTitles: false })

  const presetKey = {}
  const presetScope = createScope(ctx, presetKey)
  const scopes: Scope[] = [presetScope]
  // createScope's own fiber does not inject services. A child that lists
  // them inherits the scope tag, which is where a preset plugin registers.
  const preset = await injected(presetScope)
  assert.equal(scopeOf(preset), presetKey)
  preset.systemPrompt.section({
    name: 'tool:pwsh',
    order: preset.systemPrompt.getSectionOrder('TOOL_PWSH'),
    text: OFFICIAL_PWSH,
  })
  preset.systemPrompt.section({
    name: 'tool:bash',
    order: preset.systemPrompt.getSectionOrder('TOOL_BASH'),
    text: OFFICIAL_BASH,
  })

  async function makeAgent(id: string, cwd: string): Promise<HostAgent> {
    const agent = { session: { id, header: { cwd } } } as HostAgent
    const scope = createScope(ctx, agent, { parent: presetKey })
    scopes.push(scope)
    agent.ctx = await injected(scope)
    directories.set(id, cwd)
    assert.equal(scopeOf(agent.ctx), agent)
    return agent
  }

  async function created(agent: HostAgent): Promise<void> {
    const dispatch = ctx as unknown as { serial(name: string, payload: { agent: HostAgent }): Promise<void> }
    await dispatch.serial('agent/created', { agent })
  }

  function emitCwd(agent: HostAgent, cwd: string): void {
    directories.set(agent.session.id, cwd)
    const emit = ctx as unknown as { emit(thisArg: object, name: string, session: object, event: object): void }
    emit.emit(scopeTarget(agent.session, agent), 'session/event', agent.session, {
      type: 'working-directory/change',
      data: { cwd },
    })
  }

  async function rendered(agent: HostAgent): Promise<{ tools: string[], prompt: string, context: string }> {
    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    return {
      tools: assembly.tools.map(tool => tool.name),
      prompt: renderPrompt(assembly),
      context: renderContextSnapshot(assembly),
    }
  }

  return {
    ctx,
    preset,
    makeAgent,
    created,
    emitCwd,
    rendered,
    async close() {
      await Promise.all(scopes.map(scope => scope.dispose()))
    },
  }
}

test('hiding an ancestor pwsh does not blank the static tool:pwsh section', async () => {
  const host = await boot()
  try {
    host.preset.tools.register(windowsShell('pwsh'))
    const agent = await host.makeAgent('ancestor', remoteCwd)
    const other = await host.makeAgent('other', localCwd)
    const hide = agent.ctx.tools.restrict({ deny: ['pwsh'] })
    const hidden = await host.rendered(agent)
    assert.equal(hidden.tools.includes('pwsh'), false)
    assert.match(hidden.prompt, /On Windows a killed process settles/)
    hide()

    await host.created(agent)
    await host.created(other)
    const remote = await host.rendered(agent)
    assert.equal(remote.tools.includes('pwsh'), false)
    assert.equal(remote.tools.includes('bash'), true)
    assert.match(remote.prompt, /POSIX host/)
    assert.match(remote.prompt, /Check the \[exit code: N\] marker/)
    assert.doesNotMatch(remote.prompt, /On Windows a killed process settles/)
    assert.match(remote.context, /\/srv\/app/)
    assert.equal(agent.session.header.cwd, remoteCwd)

    const untouched = await host.rendered(other)
    assert.equal(untouched.tools.includes('pwsh'), true)
    assert.equal(untouched.tools.includes('bash'), false)
    assert.match(untouched.prompt, /On Windows a killed process settles/)
    assert.doesNotMatch(untouched.context, /\/srv\/app/)

    host.emitCwd(agent, localCwd)
    assert.equal(agent.session.header.cwd, remoteCwd)
    const left = await host.rendered(agent)
    assert.equal(left.tools.includes('pwsh'), true)
    assert.equal(left.tools.includes('bash'), false)
    assert.match(left.prompt, /On Windows a killed process settles/)
    assert.doesNotMatch(left.prompt, /POSIX host/)
    assert.doesNotMatch(left.context, /\/srv\/app/)
    const otherAfter = await host.rendered(other)
    assert.equal(otherAfter.tools.includes('bash'), false)

    host.emitCwd(agent, remoteCwd)
    const again = await host.rendered(agent)
    assert.equal(again.tools.includes('bash'), true)
    assert.equal(again.tools.includes('pwsh'), false)
    assert.doesNotMatch(again.prompt, /On Windows a killed process settles/)
    assert.match(again.context, /\/srv\/app/)
    assert.equal((await host.rendered(other)).tools.includes('bash'), false)
  } finally {
    await host.close()
  }
})

test('a complete persona keeps the filtered tool list and drops every section', async () => {
  const host = await boot()
  try {
    host.preset.tools.register(windowsShell('pwsh'))
    host.preset.systemPrompt.section({
      name: 'persona:minimal',
      order: 0,
      complete: true,
      text: 'MINIMAL PERSONA',
    })
    const agent = await host.makeAgent('minimal', remoteCwd)
    await host.created(agent)
    const assembly = await host.ctx.systemPrompt.assemble({ scope: agent })
    assert.deepEqual(assembly.sections.map(section => section.name), ['persona:minimal'])
    assert.equal(renderPrompt(assembly), 'MINIMAL PERSONA')
    // A complete persona collapses sections only; the required remote-directory
    // context still reaches the model in the same runtime snapshot.
    assert.match(renderContextSnapshot(assembly), /\/srv\/app/)
    assert.equal(assembly.tools.some(tool => tool.name === 'pwsh'), false)
    assert.equal(assembly.tools.some(tool => tool.name === 'bash'), true)
  } finally {
    await host.close()
  }
})

test('ancestor pwsh leaves the PTC SDK and a scope-local pwsh stays in it', async () => {
  const host = await boot()
  try {
    host.preset.tools.register(windowsShell('pwsh'))
    const ancestor = await host.makeAgent('ancestor-ptc', remoteCwd)
    const ancestorRegistry = await presentPtc(ancestor)
    await host.created(ancestor)
    const ancestorView = await host.rendered(ancestor)
    assert.deepEqual(ancestorView.tools, ['run_code'])
    assert.doesNotMatch(ancestorView.prompt, /\bpwsh:/)
    // 0.2.3 renders the PTC SDK only inside a model step (`toolStep`), so an
    // assembly built outside one carries no `bash:` line. What the ancestor's
    // prompt must still prove is that bash stays described while pwsh does not.
    assert.ok(ancestorView.prompt.includes(OFFICIAL_BASH), 'the ancestor still describes bash')
    // A PTC root offers only its program entry, so the ancestor's `getAll()`
    // can never list `pwsh`; the bindings are where a preset tool shows up.
    assert.equal(ancestorRegistry?.bindings(ancestor).some(tool => tool.name === 'pwsh') ?? false, false)

    // The ancestor name is restrictable, so restrict succeeds and still
    // cannot hide the copy registered on the agent itself.
    const overlaid = await host.makeAgent('overlaid-ptc', remoteCwd)
    overlaid.ctx.tools.register(windowsShell('pwsh'))
    const overlaidRegistry = await presentPtc(overlaid)
    await host.created(overlaid)
    const overlaidView = await host.rendered(overlaid)
    assert.deepEqual(overlaidView.tools, ['run_code'])
    // The scope-local pwsh is reachable, but its SDK line is a model-step
    // artifact now, so the registry listing is the assertion that can see it.
    assert.equal(overlaidRegistry?.bindings(overlaid).some(tool => tool.name === 'pwsh') ?? false, true)
  } finally {
    await host.close()
  }

  const isolated = await boot()
  try {
    const local = await isolated.makeAgent('local-ptc', remoteCwd)
    local.ctx.tools.register(windowsShell('pwsh'))
    const localRegistry = await presentPtc(local)
    // 0.2.3 makes `restrict({ deny })` accept a name no source provides, so a
    // deny of an ancestor-only name stops throwing. The plugin only ever ran
    // this deny to hide an ancestor tool, and it still may: what must hold now
    // is that the call does not fail on a name it cannot hide. A host that
    // still throws the old "unknown global tool" error stays tolerated by
    // `isUnknownRestrictError`, which is why both outcomes are acceptable.
    const denied = thrownDeny(local, 'pwsh')
    assert.ok(
      denied === undefined || isUnknownRestrictError(denied),
      `denying an ancestor-only name must not fail the remote agent; got ${String(denied)}`,
    )
    await isolated.created(local)
    const localView = await isolated.rendered(local)
    assert.deepEqual(localView.tools, ['run_code'])
    // The `pwsh:` line this used to assert was the PTC SDK listing, which
    // 0.2.3 renders only inside a model step. The bindings are the durable
    // statement that a scope-local pwsh reached the program's environment.
    assert.equal(localRegistry?.bindings(local).some(tool => tool.name === 'pwsh') ?? false, true)
    assert.equal(isUnknownRestrictError(thrownRestrict(isolated.ctx)), false)
    const reserved = thrownDeny(local, 'run_code')
    assert.equal(isUnknownRestrictError(reserved), false)
    // 0.2.3 rewrote this message from "reserved PTC mode" to
    // `cannot name reserved PTC program entry "run_code"`. Assert the fact both
    // wordings carry — a reserved program entry cannot be restricted — rather
    // than either sentence.
    assert.match(reserved instanceof Error ? reserved.message : '', /reserved PTC/)
  } finally {
    await isolated.close()
  }
})

function thrownRestrict(scope: { tools: { restrict(filter: { deny: readonly string[] }): () => void } }): unknown {
  try {
    scope.tools.restrict({ deny: ['pwsh'] })
    return undefined
  } catch (error) {
    return error
  }
}

function thrownDeny(agent: HostAgent, name: string): unknown {
  try {
    agent.ctx.tools.restrict({ deny: [name] })
    return undefined
  } catch (error) {
    return error
  }
}

test('the remote directory context sits right after the working-directory context', async () => {
  const host = await boot()
  try {
    host.preset.systemPrompt.context({
      name: 'working-directory:current',
      order: host.preset.systemPrompt.getContextOrder('WORKING_DIRECTORY'),
      required: true,
      interpolate: false,
      text: 'Current working directory: "PLACEHOLDER".',
    })
    const agent = await host.makeAgent('ordered', remoteCwd)
    await host.created(agent)
    const view = await host.rendered(agent)
    const cwdAt = view.context.indexOf('Current working directory: "PLACEHOLDER".')
    const remoteAt = view.context.indexOf('/srv/app')
    assert.ok(cwdAt >= 0, 'the working-directory context is present')
    assert.ok(remoteAt > cwdAt, 'the remote directory follows it in the same snapshot')
  } finally {
    await host.close()
  }
})

test('terminal_open fails closed without a spawn bridge and passes through locally', async () => {
  // Official `resolve(sessionCwd, args.cwd)` drops the session directory when
  // the model passes an absolute path. The wrapper has to hand the official
  // execute a placeholder on this host. A real ToolRuntime mount proves that
  // wrapper is the one captured across scope layers, and that a local session
  // still reaches the official execute unchanged.
  const root = mkdtempSync(join(tmpdir(), 'dsh-terminal-open-registry-'))
  const previousRoot = process.env.DSH_SSH_REMOTE_ROOT
  process.env.DSH_SSH_REMOTE_ROOT = root
  const host = await boot()
  try {
    const cwd = mapRemoteToLocal('host1', '/srv/app')!
    const seen: Array<Record<string, unknown>> = []
    host.preset.tools.register(defineTool({
      name: 'terminal_open',
      description: 'official persistent terminal',
      parameters: {
        type: { type: 'string', description: 'backend type', required: true },
        cwd: { type: 'string', description: 'directory' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { sessionId: { type: 'string' } } },
        render: () => [{ type: 'text', text: '' }],
      },
      async execute(args) {
        seen.push(args as Record<string, unknown>)
        return { sessionId: 'official-1' }
      },
    }))
    const remote = await host.makeAgent('term-remote', cwd)
    const local = await host.makeAgent('term-local', localCwd)
    await host.created(remote)
    await host.created(local)

    type LooseTool = { execute: (args: unknown, exec: unknown) => Promise<unknown> }
    const remoteTool = remote.ctx.tools.get('terminal_open', remote) as unknown as LooseTool
    assert.ok(remoteTool, 'the wrapper shadows the preset tool for a remote session')
    // This fixture has no spawn bridge/sandbox, so the remote call must fail
    // closed instead of reaching the official local PTY fallback.
    await assert.rejects(
      () => remoteTool.execute({ type: 'shell', cwd: '/srv/lib' }, { agent: remote }),
      /terminal_open is not ready in this remote workspace yet/,
    )
    const localTool = local.ctx.tools.get('terminal_open', local) as unknown as LooseTool
    assert.ok(localTool)
    const result = await localTool.execute({ type: 'shell', cwd: '/srv/lib' }, { agent: local }) as { sessionId: string }
    assert.equal(result.sessionId, 'official-1')
    assert.equal(seen[0]?.cwd, '/srv/lib')
  } finally {
    if (previousRoot === undefined) delete process.env.DSH_SSH_REMOTE_ROOT
    else process.env.DSH_SSH_REMOTE_ROOT = previousRoot
    rmSync(root, { recursive: true, force: true })
    await host.close()
  }
})

test('a remote bash schema tells the model the timeout kills the remote command', async () => {
  // `defineTool` compiles `parameters` to JSON Schema before registration, so
  // the captured official schema exposes `properties.timeoutMs`. The rewritten
  // description is the only signal that a remote timeout kills the command on
  // the SSH host rather than on this machine.
  const host = await boot()
  try {
    host.preset.tools.register(defineTool({
      name: 'bash',
      description: 'official bash',
      parameters: {
        command: { type: 'string', required: true, description: 'command' },
        description: { type: 'string', required: true, description: 'why' },
        timeoutMs: { type: 'integer', description: 'local timeout' },
      },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string' } } },
        render: () => [{ type: 'text', text: '' }],
      },
      async execute() {
        return { text: '' }
      },
    }))
    const agent = await host.makeAgent('timeout-remote', remoteCwd)
    await host.created(agent)
    const assembly = await host.ctx.systemPrompt.assemble({ scope: agent })
    const bash = assembly.tools.find(tool => tool.name === 'bash')
    assert.ok(bash, 'the remote bash shadow is present')
    const parameters = bash.parameters as { properties?: Record<string, { description?: string }> }
    assert.match(parameters.properties?.timeoutMs?.description ?? '', /remote command is killed/)
  } finally {
    await host.close()
  }
})
