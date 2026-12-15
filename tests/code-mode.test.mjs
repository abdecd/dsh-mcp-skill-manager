import test from 'node:test'
import assert from 'node:assert/strict'
import { Context as CordisContext } from '@deepseek-ai/cordis'
import { SystemPrompt, renderPrompt, renderContextSections, renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
import { apply } from '../index.mjs'
import { loadModeRuntime } from '../src/code-mode.ts'
import { readSettings, updateSetting } from '../src/tool-settings.ts'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function definition(name, description = name) {
  return { name, description, parameters: { type: 'object' }, output: { schema: {} }, execute: async () => name }
}

async function harness(t, { language = 'typescript', programFormat = 'module' } = {}) {
  class NativeToolExecutor {
    describe(defs) { return { schemas: defs } }
  }
  class PtcExecutor {
    describe() { return { schemas: [definition('run_code', 'Host runtime instructions.')] } }
    requirePtcTransport() {
      return { ...definition('run_code'), execute: async (_, exec) => exec.toolSet.view(exec.agent) }
    }
  }
  class ToolExecutionPipeline {
    constructor(_ctx, source) { this.source = source }
  }
  const original = new NativeToolExecutor()
  const builtin = definition('read')
  const mcp = definition('mcp__demo__one', 'Read an entry')
  const defs = new Map([builtin, mcp].map(d => [d.name, d]))
  const registry = {
    selectExecutor: () => original, setExecutor: executor => { registry.current = executor },
    definitions: () => [...defs.values()], executable: name => defs.get(name),
  }
  const modules = {
    '@deepseek-ai/dsh-tool-executor-native': { NativeToolExecutor },
    '@deepseek-ai/dsh-tool-executor-ptc': {
      PtcExecutor,
      renderToolsSdk: () => { throw new Error('renderToolsSdk must not be called') },
      renderToolsSdkPy: () => { throw new Error('renderToolsSdkPy must not be called') },
    },
    '@deepseek-ai/dsh-tools/pipeline': {
      ToolExecutionPipeline,
      executeToolBatch: async (input, pipeline) => {
        const selected = pipeline.source.get(input.name, input.agent, input.toolSet)
        if (!selected) throw new Error('Unknown tool')
        return selected.execute(input.args, input)
      },
    },
    '@deepseek-ai/dsh-scope': { scopeParentOf: () => original },
  }
  const host = new CordisContext()
  t.after(() => host.fiber.dispose())
  for (const key of ['sessionProjections', 'ptcRuntime', 'loader']) host.provide(key)
  host.set('sessionProjections', {
    register: async () => ({ stateOf: () => ({ sections: [], complete: false, needsRebuild: false }) }),
  })
  host.set('ptcRuntime', { language, programFormat })
  host.set('loader', { import: name => modules[name] })
  const systemPrompt = new SystemPrompt(host, {
    includeHarnessIdentity: false,
    includeRuntimeContext: true,
    personaPrefix: { get: () => '' },
    personaSuffix: { get: () => '' },
  })
  // Match chat/minimal presets: a complete persona drops every section and
  // suppresses optional runtime context, leaving required plugin contexts.
  systemPrompt.section({
    name: 'persona:complete', order: 0, complete: true, interpolate: false, text: 'COMPLETE PERSONA',
  })
  systemPrompt.suppressRuntimeContext()

  const services = {
    tools: registry,
    loader: { import: name => modules[name] },
    systemPrompt,
    ptcRuntime: { language, programFormat },
  }
  const ctx = { get: name => services[name] }
  const agent = { ctx }
  const attach = await loadModeRuntime(ctx)
  const policy = { settings: new Map(), servers: new Map([['mcp__demo__', 'deferred']]) }
  const controls = attach(agent, policy)
  const toolSet = { view: scope => scope === agent ? defs : new Map() }
  const schemas = () => registry.current.describe([...defs.values()]).schemas
  const names = () => schemas().map(d => d.name)
  const call = (name, args = {}, set = toolSet) => registry.current.execute({ name, args, agent, toolSet: set })
  const assemble = async (signal, set = toolSet) => {
    const assembly = await systemPrompt.assemble({ scope: agent, agent, signal, toolSet: set })
    const refreshed = systemPrompt.refreshContext(assembly, { scope: agent, agent, signal })
    return { assembly, refreshed }
  }
  return { controls, defs, policy, names, schemas, call, agent, toolSet, services, systemPrompt, assemble }
}

test('manager enables the required entry on mode selection and on re-enabling a tool', async t => {
  const { agent, services, controls, names } = await harness(t)
  controls.detach()
  const root = await mkdtemp(join(tmpdir(), 'manager-auto-entry-'))
  try {
    const file = join(root, '.agents', 'tools.json')
    await updateSetting(file, 'read', { exposure: 'deferred' })
    await updateSetting(file, 'tool_search', { disabled: true })
    const patch = join(root, 'profile.yml')
    await writeFile(patch, '- insert:\n    - id: demo\n      name: "@deepseek-ai/dsh-mcp-client"\n      disabled: true\n      config: { serverName: demo, command: node }\n')
    agent.session = { id: 'fixture', header: { cwd: root } }
    let handler, attached
    Object.assign(services, {
      agents: { list: () => [agent] }, profileContext: { home: root, patchPath: patch },
      connection: { rpc: { handle: (_, callback) => { handler = callback } } },
    })
    const ctx = { ...agent.ctx, on() {}, effect() {}, inject(_, callback) { attached = callback(ctx) } }
    await apply(ctx)
    await attached
    assert.ok(names().includes('tool_search'))
    assert.equal((await readSettings(file)).get('tool_search').disabled, false)
    const rpc = async (endpoint, payload) => {
      const res = await handler(endpoint, { ...payload, sessionId: 'fixture' })
      assert.equal(res.ok, true, JSON.stringify(res.error))
      return res.value
    }
    const toggle = (id, enabled) => rpc('toggle-builtin', { kind: 'builtin', id, enabled })
    const setMode = (id, exposure) => rpc('set-mode', { kind: 'builtin', id, exposure })
    for (const [mode, entry] of [['deferred', 'tool_search'], ['codemode', 'run_code']]) {
      await toggle(entry, false)
      await setMode('read', mode)
      assert.ok(names().includes(entry))
      assert.equal((await readSettings(file)).get(entry).disabled, false)
      await toggle('read', false)
      await toggle(entry, false)
      await setMode('read', mode)
      assert.equal((await readSettings(file)).get(entry).disabled, true)
      await toggle('read', true)
      assert.ok(names().includes(entry))
    }
    const mcp = (await rpc('list', {})).globalMcps.find(item => item.serverName === 'demo')
    await toggle('tool_search', false)
    await rpc('set-mode', { ...mcp, kind: 'mcp', exposure: 'deferred' })
    assert.equal((await readSettings(file)).get('tool_search').disabled, true)
    await rpc('toggle-mcp', { ...mcp, enabled: true })
    assert.ok(names().includes('tool_search'))
    await toggle('run_code', false)
    await rpc('set-mode', { ...mcp, kind: 'mcp', exposure: 'codemode' })
    assert.ok(names().includes('run_code'))
    assert.equal((await readSettings(file)).get('run_code').disabled, false)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('deferred directory lists only admitted names and survives request context refresh', async t => {
  const { agent, call, controls, defs, names, policy, toolSet, assemble } = await harness(t)
  const image = definition('read_image')
  defs.set(image.name, image)
  policy.settings.set(image.name, { exposure: 'deferred' })
  controls.update(policy)
  assert.ok(!names().includes(image.name))

  const signal = new AbortController().signal
  const first = await assemble(signal, toolSet)
  // Complete prompt override drops all sections, but the required runtime context survives.
  assert.equal(renderPrompt(first.assembly), 'COMPLETE PERSONA')
  const snapshot = renderContextSnapshot(first.assembly)
  assert.match(snapshot, /<available-deferred-tools>\nmcp__demo__one\nread_image\n<\/available-deferred-tools>/)
  assert.equal((snapshot.match(/<available-deferred-tools>/g) ?? []).length, 1)
  assert.equal(renderContextSnapshot(first.refreshed), snapshot)

  assert.equal((await call('tool_search', { name: image.name })).tools[0].name, image.name)
  assert.ok(names().includes(image.name))

  // An empty admitted step replaces the snapshot cached for the same turn signal.
  const emptyStep = { view: () => new Map() }
  const empty = await assemble(signal, emptyStep)
  assert.equal(renderContextSnapshot(empty.assembly), '')
  assert.equal(renderContextSnapshot(empty.refreshed), '')

  policy.settings.set('tool_search', { disabled: true })
  controls.update(policy)
  const off = await assemble(new AbortController().signal, toolSet)
  assert.doesNotMatch(renderContextSnapshot(off.assembly), /available-deferred-tools/)

  controls.detach()
  const detached = await assemble(new AbortController().signal, toolSet)
  assert.equal(renderContextSnapshot(detached.assembly), '')
})

test('Code Mode context lists admitted built-in and MCP names without SDK/schema across request refresh', async t => {
  const { controls, defs, names, policy, schemas, toolSet, assemble } = await harness(t)
  const signal = new AbortController().signal
  const initial = await assemble(signal, toolSet)
  assert.equal(renderPrompt(initial.assembly), 'COMPLETE PERSONA')
  assert.doesNotMatch(renderContextSnapshot(initial.assembly), /available-codemode-tools|code-mode-sdk|mcp_catalog|interface ToolArgsMap/)
  assert.ok(!names().includes('run_code'))

  // Pure built-in Code Mode: directory lists only the built-in binding name.
  policy.settings.set('read', { exposure: 'codemode' })
  policy.servers.set('mcp__demo__', 'direct')
  controls.update(policy)
  const builtin = await assemble(signal, toolSet)
  const builtinSnapshot = renderContextSnapshot(builtin.assembly)
  assert.match(builtinSnapshot, /<available-codemode-tools>\nread\n<\/available-codemode-tools>/)
  assert.doesNotMatch(builtinSnapshot, /mcp_catalog|mcp__demo__one|code-mode-sdk|interface ToolArgsMap|ToolOutputMap/)
  assert.deepEqual(renderContextSections(builtin.assembly).map(section => section.name), ['available-codemode-tools'])
  assert.equal(renderContextSnapshot(builtin.refreshed), builtinSnapshot)

  // Mixed: built-ins and MCP bindings share the directory, sorted by name.
  // Reuse the same turn signal to prove the cached snapshot is replaced.
  policy.servers.set('mcp__demo__', 'codemode')
  controls.update(policy)
  const first = await assemble(signal, toolSet)
  const snapshot = renderContextSnapshot(first.assembly)
  assert.match(snapshot, /<available-codemode-tools>\nmcp__demo__one\nread\n<\/available-codemode-tools>/)
  assert.equal((snapshot.match(/mcp__demo__one/g) ?? []).length, 1)
  assert.equal((snapshot.match(/\bread\b/g) ?? []).length, 1)
  assert.doesNotMatch(snapshot, /mcp_catalog|available-deferred-tools|available-codemode-mcp-tools|code-mode-sdk|interface ToolArgsMap/)
  assert.deepEqual(renderContextSections(first.assembly).map(section => section.name), ['available-codemode-tools'])
  assert.equal(renderContextSnapshot(first.refreshed), snapshot)

  // run_code explains tools-only calls, mcp_catalog inspect/search, bracket
  // calls and inspect while preserving the host's own runtime instructions.
  const runCode = schemas().find(schema => schema.name === 'run_code')
  assert.match(runCode.description, /^Host runtime instructions\./)
  assert.match(runCode.description, /only through the `tools` namespace/)
  assert.match(runCode.description, /tools\["mcp_catalog"\]\(\{name:"tool-name"\}\)/)
  assert.match(runCode.description, /\{query:"keyword"\}/)
  assert.match(runCode.description, /tools\["tool-name"\]/)
  assert.match(runCode.description, /inspect/)
  assert.doesNotMatch(runCode.description, /interface ToolArgsMap|ToolOutputMap|code-mode-sdk/)

  // A narrower admitted set drops MCP bindings from the directory entirely.
  const limited = await assemble(new AbortController().signal, { view: () => new Map([['read', defs.get('read')]]) })
  const limitedSnapshot = renderContextSnapshot(limited.assembly)
  assert.match(limitedSnapshot, /<available-codemode-tools>\nread\n<\/available-codemode-tools>/)
  assert.doesNotMatch(limitedSnapshot, /mcp__demo__one|mcp_catalog|code-mode-sdk/)
  assert.equal(renderContextSnapshot(limited.refreshed), limitedSnapshot)

  // Empty directory: run_code is explicitly enabled with no Code Mode
  // bindings, so no directory tags are emitted and same-signal refresh clears.
  policy.settings.set('read', { exposure: 'direct' })
  policy.servers.set('mcp__demo__', 'direct')
  policy.settings.set('run_code', { disabled: false })
  controls.update(policy)
  assert.ok(names().includes('run_code'))
  const empty = await assemble(signal, toolSet)
  assert.equal(renderContextSnapshot(empty.assembly), '')
  assert.equal(renderContextSnapshot(empty.refreshed), '')

  // Disabling run_code removes the context altogether.
  policy.settings.set('run_code', { disabled: true })
  controls.update(policy)
  const off = await assemble(new AbortController().signal, toolSet)
  const offSnapshot = renderContextSnapshot(off.assembly)
  assert.doesNotMatch(offSnapshot, /code-mode-sdk|available-codemode-tools|mcp_catalog/)
  assert.equal(renderContextSnapshot(off.refreshed), offSnapshot)

  controls.detach()
  const detached = await assemble(new AbortController().signal, toolSet)
  assert.equal(renderContextSnapshot(detached.assembly), '')
})

test('legacy Python runtime keeps host instructions and the unified directory without SDK rendering', async t => {
  const { controls, policy, schemas, toolSet, assemble } = await harness(t, { language: 'python' })
  policy.settings.set('read', { exposure: 'codemode' })
  policy.servers.set('mcp__demo__', 'codemode')
  controls.update(policy)
  const signal = new AbortController().signal
  const assembled = await assemble(signal, toolSet)
  const snapshot = renderContextSnapshot(assembled.assembly)
  assert.match(snapshot, /<available-codemode-tools>\nmcp__demo__one\nread\n<\/available-codemode-tools>/)
  assert.doesNotMatch(snapshot, /code-mode-sdk|mcp_catalog|interface ToolArgsMap/)
  assert.equal(renderContextSnapshot(assembled.refreshed), snapshot)
  const runCode = schemas().find(schema => schema.name === 'run_code')
  assert.match(runCode.description, /^Host runtime instructions\./)
  assert.match(runCode.description, /tools\["mcp_catalog"\]/)
  assert.match(runCode.description, /\{"query":"keyword"\}/)
  assert.match(runCode.description, /inspect/)
  assert.doesNotMatch(runCode.description, /interface ToolArgsMap|ToolOutputMap/)
})

test('direct, deferred and Code Mode change both declarations and dispatch', async t => {
  const { controls, policy, defs, names, schemas, call, agent, toolSet } = await harness(t)
  assert.deepEqual(names(), ['read', 'tool_search'])
  await assert.rejects(call('mcp__demo__one'), /Unknown/)
  assert.equal((await call('tool_search', { query: 'demo entry' })).tools[0].name, 'mcp__demo__one')
  assert.ok(names().includes('mcp__demo__one'))
  await assert.rejects(call('mcp__demo__one'), /Unknown/)
  assert.equal(await call('mcp__demo__one', {}, { view: toolSet.view }), 'mcp__demo__one')
  policy.servers.set('mcp__demo__', 'codemode')
  controls.update(policy)
  assert.deepEqual(names(), ['read', 'run_code'])
  const runCode = schemas().find(schema => schema.name === 'run_code')
  assert.match(runCode.description, /^Host runtime instructions\./)
  assert.match(runCode.description, /tools\["mcp_catalog"\]\(\{name:"tool-name"\}\)/)
  assert.match(runCode.description, /\{query:"keyword"\}/)
  assert.match(runCode.description, /tools\["tool-name"\]/)
  assert.match(runCode.description, /inspect/)
  await assert.rejects(call('mcp__demo__one'), /Unknown/)
  const bindings = await call('run_code')
  assert.deepEqual([...bindings.keys()], ['mcp__demo__one', 'mcp_catalog'])
  const catalog = bindings.get('mcp_catalog')
  const args = { name: 'mcp__demo__one' }
  const detail = await catalog.execute(args, { agent, toolSet })
  assert.deepEqual(detail.tools[0].inputSchema, { type: 'object' })
  await assert.rejects(catalog.execute({ name: 'read' }, { agent, toolSet }), /Unknown/)
  await assert.rejects(catalog.execute(args, { agent: {}, toolSet }), /Unknown/)
  defs.delete(args.name)
  await assert.rejects(catalog.execute(args, { agent, toolSet }), /Unknown/)
  policy.settings.set('read', { disabled: true, exposure: 'codemode' })
  controls.update(policy)
  assert.deepEqual(names(), [])
  await assert.rejects(call('read'), /Unknown/)
  controls.detach()
  assert.deepEqual(names(), ['read'])
})

test('Code Mode mcp_catalog queries built-in and MCP bindings and excludes itself', async t => {
  const { controls, policy, defs, names, call, agent, toolSet } = await harness(t)
  // Pure built-in Code Mode.
  policy.settings.set('read', { exposure: 'codemode' })
  controls.update(policy)
  assert.ok(names().includes('run_code'))
  let bindings = await call('run_code')
  assert.deepEqual([...bindings.keys()], ['read', 'mcp_catalog'])
  let catalog = bindings.get('mcp_catalog')
  const detail = await catalog.execute({ name: 'read' }, { agent, toolSet })
  assert.equal(detail.tools[0].name, 'read')
  assert.deepEqual(detail.tools[0].inputSchema, { type: 'object' })
  assert.deepEqual(detail.tools[0].outputSchema, {})
  assert.deepEqual((await catalog.execute({ query: 'read' }, { agent, toolSet })).tools.map(tool => tool.name), ['read'])
  await assert.rejects(catalog.execute({ name: 'mcp_catalog' }, { agent, toolSet }), /Unknown tool in this step/)

  // Mixed: built-in and MCP bindings share one queryable catalog, but the
  // directory helper itself is not a listed binding.
  policy.servers.set('mcp__demo__', 'codemode')
  controls.update(policy)
  bindings = await call('run_code')
  assert.deepEqual([...bindings.keys()], ['read', 'mcp__demo__one', 'mcp_catalog'])
  catalog = bindings.get('mcp_catalog')
  assert.deepEqual((await catalog.execute({ query: '' }, { agent, toolSet })).tools.map(tool => tool.name), ['mcp__demo__one', 'read'])
  assert.deepEqual((await catalog.execute({ query: 'read' }, { agent, toolSet })).tools.map(tool => tool.name), ['mcp__demo__one', 'read'])
  assert.deepEqual((await catalog.execute({ name: 'read' }, { agent, toolSet })).tools.map(tool => tool.name), ['read'])
  // Catalog honors fresh step admission: a limited set hides the MCP binding.
  const limited = { view: () => new Map([['read', defs.get('read')]]) }
  await assert.rejects(catalog.execute({ name: 'mcp__demo__one' }, { agent, toolSet: limited }), /Unknown tool in this step/)
})

test('tool_search treats a blank exact name like an omitted name', async t => {
  const { call } = await harness(t)
  const query = 'view local image file path display image open image vision'
  assert.deepEqual(await call('tool_search', { query, name: '', offset: 0 }), { tools: [], nextOffset: null })
  const matches = await call('tool_search', { query: 'entry', name: '  ' })
  assert.deepEqual(matches.tools.map(tool => tool.name), ['mcp__demo__one'])
  await assert.rejects(call('tool_search', { query: 'entry', name: 'missing' }), /Unknown tool in this step/)
})

test('Code Mode catalog paginates, validates offsets and respects fresh step admission', async t => {
  const { controls, policy, defs, call, agent, toolSet } = await harness(t)
  policy.servers.set('mcp__demo__', 'codemode')
  controls.update(policy)
  for (let i = 0; i < 17; i++) {
    const tool = definition('mcp__demo__item' + i, 'Searchable')
    defs.set(tool.name, tool)
  }
  const catalog = (await call('run_code')).get('mcp_catalog')
  const query = args => catalog.execute(args, { agent, toolSet })
  const first = await query({ query: 'searchable' })
  assert.equal(first.tools.length, 16)
  assert.equal(first.nextOffset, 16)
  assert.equal((await query({ query: 'searchable', offset: first.nextOffset })).tools.length, 1)
  await assert.rejects(query({ offset: -1 }), /offset/)
})

test('builtin preferences preserve existing tools, fields and independent enable/mode choices', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'manager-tool-modes-'))
  const file = join(dir, 'tools.json')
  try {
    await writeFile(file, JSON.stringify({ custom: 1, tools: { read: { custom: 2 }, write: { exposure: 'deferred' } } }))
    await updateSetting(file, 'read', { exposure: 'codemode' })
    await updateSetting(file, 'read', { disabled: true })
    const settings = await readSettings(file)
    assert.deepEqual(settings.get('read'), { exposure: 'codemode', disabled: true })
    assert.deepEqual(settings.get('write'), { exposure: 'deferred' })
    const doc = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(doc.custom, 1)
    assert.equal(doc.tools.read.custom, 2)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
