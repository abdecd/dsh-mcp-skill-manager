import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.mjs'
import { loadModeRuntime } from '../src/code-mode.ts'
import { readSettings, updateSetting } from '../src/tool-settings.ts'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function definition(name, description = name) {
  return { name, description, parameters: { type: 'object' }, output: { schema: {} }, execute: async () => name }
}

async function harness() {
  class NativeToolExecutor {
    describe(defs) { return { schemas: defs } }
  }
  class PtcExecutor {
    describe() { return { schemas: [definition('run_code')] } }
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
    '@deepseek-ai/dsh-tool-executor-ptc': { PtcExecutor, renderToolsSdk: defs => defs.map(d => d.name).join(' ') },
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
  const contexts = new Map()
  const services = { tools: registry, loader: { import: name => modules[name] },
    systemPrompt: {
      getSectionOrder: () => 0, getContextOrder: () => 0,
      context(entry) { contexts.set(entry.name, entry); return () => contexts.delete(entry.name) },
    }, ptcRuntime: { language: 'typescript' } }
  const ctx = { get: name => services[name] }
  const agent = { ctx }
  const attach = await loadModeRuntime(ctx)
  const policy = { settings: new Map(), servers: new Map([['mcp__demo__', 'deferred']]) }
  const controls = attach(agent, policy)
  const toolSet = { view: scope => scope === agent ? defs : new Map() }
  const names = () => registry.current.describe([...defs.values()]).schemas.map(d => d.name)
  const call = (name, args = {}, set = toolSet) => registry.current.execute({ name, args, agent, toolSet: set })
  return { controls, defs, policy, names, call, agent, toolSet, contexts, services }
}

test('manager enables the required entry on mode selection and on re-enabling a tool', async () => {
  const { agent, services, controls, names } = await harness()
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

test('deferred directory lists only admitted names and survives request context refresh', async () => {
  const { agent, call, contexts, controls, defs, names, policy, toolSet } = await harness()
  const image = definition('read_image')
  defs.set(image.name, image)
  policy.settings.set(image.name, { exposure: 'deferred' })
  controls.update(policy)
  const entry = contexts.get('available-deferred-tools')
  const signal = new AbortController().signal
  const scope = { scope: agent, signal }
  const directory = '<available-deferred-tools>\nmcp__demo__one\nread_image\n</available-deferred-tools>'
  assert.equal(entry.required, true)
  assert.equal(entry.text({ ...scope, toolSet }), directory)
  assert.equal(entry.text(scope), directory)
  assert.ok(!names().includes(image.name))
  assert.equal((await call('tool_search', { name: image.name })).tools[0].name, image.name)
  assert.ok(names().includes(image.name))
  const emptyStep = { view: () => new Map() }
  assert.equal(entry.text({ ...scope, toolSet: emptyStep }), '')
  assert.equal(entry.text(scope), '')
  policy.settings.set('tool_search', { disabled: true })
  controls.update(policy)
  assert.equal(entry.text({ ...scope, toolSet }), '')
  controls.detach()
  assert.equal(contexts.size, 0)
})

test('Code Mode context carries only admitted SDK bindings and MCP names across request refresh', async () => {
  const { agent, contexts, controls, defs, policy, toolSet } = await harness()
  const sdk = contexts.get('code-mode-sdk')
  const scope = { scope: agent, signal: new AbortController().signal }
  assert.equal(sdk.required, true)
  assert.equal(sdk.text({ ...scope, toolSet }), '')
  policy.settings.set('read', { exposure: 'codemode' })
  policy.servers.set('mcp__demo__', 'codemode')
  controls.update(policy)
  const text = sdk.text({ ...scope, toolSet })
  assert.match(text, /\bread\b/)
  assert.match(text, /\bmcp_catalog\b/)
  assert.match(text, /<available-codemode-mcp-tools>\nmcp__demo__one\n<\/available-codemode-mcp-tools>/)
  assert.equal(sdk.text(scope), text)
  assert.equal(sdk.text({ ...scope, signal: new AbortController().signal }), '')
  assert.doesNotMatch(sdk.text({ ...scope, toolSet: { view: () => new Map([['read', defs.get('read')]]) } }), /mcp__demo__one/)
  policy.settings.set('run_code', { disabled: true })
  controls.update(policy)
  assert.equal(sdk.text({ ...scope, toolSet }), '')
  assert.equal(sdk.text(scope), '')
})

test('direct, deferred and Code Mode change both declarations and dispatch', async () => {
  const { controls, policy, defs, names, call, agent, toolSet } = await harness()
  assert.deepEqual(names(), ['read', 'tool_search'])
  await assert.rejects(call('mcp__demo__one'), /Unknown/)
  assert.equal((await call('tool_search', { query: 'demo entry' })).tools[0].name, 'mcp__demo__one')
  assert.ok(names().includes('mcp__demo__one'))
  await assert.rejects(call('mcp__demo__one'), /Unknown/)
  assert.equal(await call('mcp__demo__one', {}, { view: toolSet.view }), 'mcp__demo__one')
  policy.servers.set('mcp__demo__', 'codemode')
  controls.update(policy)
  assert.deepEqual(names(), ['read', 'run_code'])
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

test('tool_search treats a blank exact name like an omitted name', async () => {
  const { call } = await harness()
  const query = 'view local image file path display image open image vision'
  assert.deepEqual(await call('tool_search', { query, name: '', offset: 0 }), { tools: [], nextOffset: null })
  const matches = await call('tool_search', { query: 'entry', name: '  ' })
  assert.deepEqual(matches.tools.map(tool => tool.name), ['mcp__demo__one'])
  await assert.rejects(call('tool_search', { query: 'entry', name: 'missing' }), /Unknown tool in this step/)
})

test('Code Mode catalog paginates, validates offsets and respects fresh step admission', async () => {
  const { controls, policy, defs, call, agent, toolSet } = await harness()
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
