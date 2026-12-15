import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { SystemPrompt, renderPrompt, renderContextSections, renderContextSnapshot } from '@deepseek-ai/dsh-system-prompt'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import { createScope } from '@deepseek-ai/dsh-scope'
import { loadModeRuntime } from '../src/code-mode.ts'

function definition(name, description = name) {
  return {
    name,
    description,
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    execute: async () => name,
  }
}

const snapshotSections = assembly => renderContextSections(assembly).map(section => section.name)
const contextText = (assembly, name) => renderContextSections(assembly).find(section => section.name === name)?.text ?? ''

async function fixture(t, { ptc = false, tools = ['read', 'write', 'mcp__demo__one', 'hidden'], policy } = {}) {
  const ctx = new Context()
  for (const key of ['sessionProjections', 'ptcRuntime', 'loader', 'workingDirectory']) ctx.provide(key)
  ctx.set('sessionProjections', {
    register: async () => ({ stateOf: () => ({ sections: [], complete: false, needsRebuild: false }) }),
  })
  // Minimal PTC runtime seam: the manager's host wiring still builds real
  // bindings, so a run_code program can execute mcp_catalog against them.
  const ptcRuntime = {
    language: 'typescript',
    programFormat: 'module',
    executionInstructions: 'HOST_RUNTIME_INSTRUCTIONS',
    sandboxMode: undefined,
    timeout: undefined,
    retainsState: false,
    resolve(request) { return { ...request, cwd: request.cwd ?? '/tmp', timeoutMs: null } },
    async run(spec) {
      const plan = JSON.parse(spec.program)
      const namespace = spec.bindings.find(binding => binding.global === 'tools')
      const results = []
      for (const call of plan.calls) {
        const fn = namespace.functions[call.name]
        if (!fn) throw new Error(`missing binding ${call.name}`)
        const raw = await fn(call.args)
        // Inspectable binding values deliver their JSON object to programs.
        results.push(raw !== null && typeof raw === 'object' && 'value' in raw && 'text' in raw ? raw.value : raw)
      }
      return { output: [{ type: 'text', text: JSON.stringify(results) }] }
    },
    async release() {},
  }
  ctx.set('ptcRuntime', ptcRuntime)
  ctx.set('workingDirectory', { ensure: async () => '/tmp' })
  ctx.set('loader', { import: name => import(name) })

  const prompt = new SystemPrompt(ctx, {
    includeHarnessIdentity: false,
    includeRuntimeContext: true,
    personaPrefix: { get: () => '' },
    personaSuffix: { get: () => '' },
  })
  new ToolsService(ctx)

  const presetKey = { kind: 'preset' }
  const preset = createScope(ctx, presetKey)
  const agent = { session: { id: 'one', header: {}, firstLiveSeq: 0, append: () => {} } }
  const agentScope = createScope(ctx, agent, { parent: presetKey })
  agent.ctx = agentScope.ctx

  const root = ptc ? new PtcToolRegistry(preset.ctx, { name: 'run_code' }) : new NativeToolRegistry()
  preset.ctx.tools.setRoot(root)
  for (const name of tools) preset.ctx.tools.register(definition(name, `${name} description`))
  agent.ctx.tools.restrict({ deny: ['hidden'] })

  // DSH chat/minimal presets: a complete persona replaces every section, and
  // runtime context is suppressed unless a contributor marks it required.
  preset.ctx.systemPrompt.section({
    name: 'persona:complete', order: 0, complete: true, interpolate: false, text: 'COMPLETE PERSONA',
  })
  preset.ctx.systemPrompt.suppressRuntimeContext()

  const attach = await loadModeRuntime(ctx)
  const modePolicy = policy ?? {
    settings: new Map([['read', { exposure: 'direct' }], ['write', { exposure: 'deferred' }]]),
    servers: new Map([['mcp__demo__', 'codemode']]),
  }
  const modes = attach(agent, modePolicy)
  assert.ok(modes, 'manager must attach to the real ToolsService registry')

  const capture = () => ToolStep.capture(ctx.tools, agent)
  const promptFor = async (toolStep, signal) => {
    const assembly = await prompt.assemble({ scope: agent, agent, signal, toolStep })
    const refreshed = prompt.refreshContext(assembly, { scope: agent, agent, signal })
    return { assembly, refreshed }
  }
  const step = async signal => {
    const toolStep = capture()
    return { toolStep, ...await promptFor(toolStep, signal) }
  }

  t.after(async () => {
    modes.detach()
    await agentScope.dispose()
    await preset.dispose()
    await ctx.fiber.dispose()
  })
  return { ctx, prompt, attach, agent, preset, presetKey, policy: modePolicy, modes, capture, promptFor, step }
}

for (const ptc of [false, true]) {
  test(`registry ${ptc ? 'PTC' : 'Native'}: scoped modes, step admission, live switches and detach`, async t => {
    const { ctx, agent, presetKey, attach, policy, modes, capture, promptFor, step } = await fixture(t, { ptc })
    const names = () => capture().declarations.map(definition => definition.name)

    assert.equal(modes.defaultExposure(), ptc ? 'codemode' : 'direct')
    assert.deepEqual(names(), ['read', 'tool_search', 'run_code'])
    assert.ok(!modes.builtins().some(item => item.name === 'hidden'))
    assert.equal(ctx.tools.get('hidden', agent), undefined)

    // The old section injection is swallowed by the complete persona; the
    // required runtime context still carries the full tool catalog.
    const before = capture()
    const signal = new AbortController().signal
    const first = await promptFor(before, signal)
    assert.equal(renderPrompt(first.assembly), 'COMPLETE PERSONA')
    const directory = renderContextSnapshot(first.assembly)
    assert.match(directory, /<available-deferred-tools>\nwrite\n<\/available-deferred-tools>/)
    assert.match(directory, /<available-codemode-tools>\nmcp__demo__one\n<\/available-codemode-tools>/)
    assert.doesNotMatch(directory, /mcp_catalog|available-codemode-mcp-tools|code-mode-sdk|interface ToolArgsMap|hidden/)
    assert.equal(renderContextSnapshot(first.refreshed), directory)

    const runCode = first.assembly.tools.find(tool => tool.name === 'run_code')
    assert.match(runCode.description, /only through the `tools` namespace/)
    assert.match(runCode.description, /tools\["mcp_catalog"\]\(\{name:"tool-name"\}\)/)
    assert.match(runCode.description, /\{query:"keyword"\}/)
    assert.match(runCode.description, /tools\["tool-name"\]/)
    assert.match(runCode.description, /inspect/)
    assert.match(runCode.description, /HOST_RUNTIME_INSTRUCTIONS/)
    assert.match(runCode.description, /Each program starts in the Session's current directory\./)
    assert.doesNotMatch(runCode.description, /interface ToolArgsMap|ToolOutputMap|code-mode-sdk/)

    // Deferred tools are not callable in the declaring step; tool_search
    // executes against it and the next step declares the unlocked tool.
    assert.equal(ctx.tools.get('write', agent), undefined)
    const search = ctx.tools.get('tool_search', agent)
    assert.equal(search, before.declarations.find(definition => definition.name === 'tool_search'))
    const found = await search.execute({ name: 'write' }, { agent, toolStep: before })
    assert.deepEqual(found.tools.map(tool => tool.name), ['write'])
    assert.equal(before.declares(ctx.tools.get('write', agent)), false)
    const nextNames = capture().declarations.map(definition => definition.name)
    assert.ok(nextNames.includes('write'))

    // Live switches move tools between direct, deferred, Code Mode and hidden.
    policy.settings.set('write', { disabled: true, exposure: 'deferred' })
    policy.servers.set('mcp__demo__', 'direct')
    policy.settings.set('run_code', { disabled: true })
    modes.update(policy)
    assert.deepEqual(names(), ['read', 'mcp__demo__one'])
    assert.deepEqual(ctx.tools.getAll(presetKey).map(definition => definition.name),
      ptc ? ['run_code'] : ['read', 'write', 'mcp__demo__one', 'hidden'])

    // Detach restores the inherited root; re-attach restores managed modes
    // without duplicating runtime contexts.
    modes.detach()
    assert.deepEqual(names(), ptc ? ['run_code'] : ['read', 'write', 'mcp__demo__one'])
    const next = attach(agent, policy)
    assert.deepEqual(names(), ['read', 'mcp__demo__one'])
    const again = await step(new AbortController().signal)
    assert.deepEqual(snapshotSections(again.assembly), [])
    assert.equal(renderContextSnapshot(again.assembly), '')
    next.detach()
  })

  test(`registry ${ptc ? 'PTC' : 'Native'}: required runtime contexts cover complete prompts, refresh per signal and switch modes without duplicates`, async t => {
    const policy = {
      settings: new Map([
        ['read', { exposure: 'direct' }],
        ['write', { exposure: 'deferred' }],
        ['edit', { exposure: 'codemode' }],
      ]),
      servers: new Map([
        ['mcp__demo__', 'codemode'],
        ['mcp__other__', 'deferred'],
      ]),
    }
    const { ctx, agent, attach, policy: modePolicy, modes, step } = await fixture(t, {
      ptc,
      tools: ['read', 'write', 'edit', 'mcp__demo__one', 'mcp__other__one', 'hidden'],
      policy,
    })
    assert.equal(modes.defaultExposure(), ptc ? 'codemode' : 'direct')

    // Step 1: direct read, deferred write + mcp__other__, codemode edit + mcp__demo__.
    const signal = new AbortController().signal
    const first = await step(signal)
    assert.deepEqual(first.toolStep.declarations.map(definition => definition.name), ['read', 'tool_search', 'run_code'])
    assert.deepEqual(first.assembly.tools.map(tool => tool.name), ['read', 'run_code', 'tool_search'])

    // A complete persona suppresses every prompt section, including the old
    // section-based catalog injection. Required runtime contexts still reach the model.
    assert.equal(renderPrompt(first.assembly), 'COMPLETE PERSONA')
    assert.deepEqual(first.assembly.sections.map(section => section.name), ['persona:complete'])
    const snapshot = renderContextSnapshot(first.assembly)
    assert.match(snapshot, /<available-deferred-tools>\nmcp__other__one\nwrite\n<\/available-deferred-tools>/)
    assert.match(snapshot, /<available-codemode-tools>\nedit\nmcp__demo__one\n<\/available-codemode-tools>/)
    assert.doesNotMatch(snapshot, /interface ToolArgsMap|ToolOutputMap|code-mode-sdk|available-codemode-mcp-tools|mcp_catalog/)
    assert.equal((snapshot.match(/mcp__demo__one/g) ?? []).length, 1)
    assert.equal((snapshot.match(/mcp__other__one/g) ?? []).length, 1)
    assert.equal((snapshot.match(/available-deferred-tools/g) ?? []).length, 2)
    assert.ok(!snapshot.includes('hidden'))
    assert.deepEqual(snapshotSections(first.assembly), ['available-deferred-tools', 'available-codemode-tools'])

    // The host refreshes runtime context with the same turn signal but no toolStep.
    assert.deepEqual(renderContextSections(first.refreshed), renderContextSections(first.assembly))
    assert.equal(renderContextSnapshot(first.refreshed), snapshot)

    // The exact declared entry is resolvable and deferred tools stay out until searched.
    assert.equal(ctx.tools.get('write', agent), undefined)
    const search = ctx.tools.get('tool_search', agent)
    assert.equal(search, first.toolStep.declarations.find(definition => definition.name === 'tool_search'))
    const found = await search.execute({ name: 'write' }, { agent, toolStep: first.toolStep })
    assert.deepEqual(found.tools.map(tool => tool.name), ['write'])
    assert.equal(first.toolStep.declares(ctx.tools.get('write', agent)), false)
    assert.ok(ctx.tools.get('write', agent))

    // Step 2 (same turn signal): overwrite cached snapshots after mode changes.
    modePolicy.settings.set('read', { exposure: 'deferred' })
    modePolicy.settings.set('write', { exposure: 'direct' })
    modePolicy.settings.set('edit', { exposure: 'direct' })
    modePolicy.settings.set('run_code', { disabled: true })
    modePolicy.servers.set('mcp__demo__', 'direct')
    modePolicy.servers.set('mcp__other__', 'deferred')
    modes.update(modePolicy)

    const second = await step(signal)
    assert.deepEqual([...second.toolStep.declarations.map(definition => definition.name)].sort(),
      ['edit', 'mcp__demo__one', 'tool_search', 'write'])
    assert.deepEqual(second.assembly.tools.map(tool => tool.name),
      ['edit', 'mcp__demo__one', 'tool_search', 'write'])
    const secondSnapshot = renderContextSnapshot(second.assembly)
    assert.match(secondSnapshot, /<available-deferred-tools>\nmcp__other__one\nread\n<\/available-deferred-tools>/)
    assert.doesNotMatch(secondSnapshot, /available-codemode-tools|available-codemode-mcp-tools|code-mode-sdk|run_code|mcp__demo__one/)
    assert.equal(renderContextSnapshot(second.refreshed), secondSnapshot)
    assert.deepEqual(snapshotSections(second.assembly), ['available-deferred-tools'])

    // Step 3 (new turn signal): switch back to Code Mode, with previous unlocked
    // names no longer leaking into the directory or leaving prompt schemas behind.
    modePolicy.settings.set('read', { exposure: 'codemode' })
    modePolicy.settings.set('write', { exposure: 'codemode' })
    modePolicy.settings.set('edit', { exposure: 'direct' })
    modePolicy.settings.set('run_code', { disabled: false })
    modePolicy.servers.set('mcp__demo__', 'codemode')
    modePolicy.servers.set('mcp__other__', 'deferred')
    modes.update(modePolicy)
    const nextSignal = new AbortController().signal
    const third = await step(nextSignal)
    assert.deepEqual([...third.toolStep.declarations.map(definition => definition.name)].sort(),
      ['edit', 'run_code', 'tool_search'])
    const thirdSnapshot = renderContextSnapshot(third.assembly)
    assert.match(thirdSnapshot, /<available-deferred-tools>\nmcp__other__one\n<\/available-deferred-tools>/)
    assert.match(thirdSnapshot, /<available-codemode-tools>\nmcp__demo__one\nread\nwrite\n<\/available-codemode-tools>/)
    assert.doesNotMatch(thirdSnapshot, /interface ToolArgsMap|ToolOutputMap|code-mode-sdk|available-codemode-mcp-tools|mcp_catalog/)
    assert.equal(renderContextSnapshot(third.refreshed), thirdSnapshot)
    assert.deepEqual(snapshotSections(third.assembly), ['available-deferred-tools', 'available-codemode-tools'])

    // Step 4 (same turn signal): all direct + entries disabled clears every
    // plugin context even though non-empty snapshots were cached for this signal.
    modePolicy.settings.set('read', { exposure: 'direct' })
    modePolicy.settings.set('write', { exposure: 'direct' })
    modePolicy.settings.set('edit', { exposure: 'direct' })
    modePolicy.settings.set('tool_search', { disabled: true })
    modePolicy.settings.set('run_code', { disabled: true })
    modePolicy.servers.set('mcp__demo__', 'direct')
    modePolicy.servers.set('mcp__other__', 'direct')
    modes.update(modePolicy)
    const fourth = await step(nextSignal)
    assert.deepEqual([...fourth.toolStep.declarations.map(definition => definition.name)].sort(),
      ['edit', 'mcp__demo__one', 'mcp__other__one', 'read', 'write'])
    assert.equal(renderContextSnapshot(fourth.assembly), '')
    assert.equal(renderContextSnapshot(fourth.refreshed), '')
    assert.equal(renderPrompt(fourth.assembly), 'COMPLETE PERSONA')

    // Detach removes every context and restores the inherited root.
    modes.detach()
    const detachedSignal = new AbortController().signal
    const detached = await step(detachedSignal)
    assert.equal(renderContextSnapshot(detached.assembly), '')
    assert.deepEqual(detached.toolStep.declarations.map(definition => definition.name),
      ptc ? ['run_code'] : ['read', 'write', 'edit', 'mcp__demo__one', 'mcp__other__one'])

    // Re-attach once: each context registers exactly once (no duplicate names/snapshots).
    modePolicy.settings.set('read', { exposure: 'direct' })
    modePolicy.settings.set('write', { exposure: 'deferred' })
    modePolicy.settings.set('edit', { exposure: 'codemode' })
    modePolicy.settings.delete('tool_search')
    modePolicy.settings.delete('run_code')
    modePolicy.servers.set('mcp__demo__', 'codemode')
    modePolicy.servers.set('mcp__other__', 'deferred')
    const again = attach(agent, modePolicy)
    assert.ok(again)
    const reassembled = await step(new AbortController().signal)
    assert.deepEqual(reassembled.toolStep.declarations.map(definition => definition.name), ['read', 'tool_search', 'run_code'])
    assert.deepEqual(snapshotSections(reassembled.assembly), ['available-deferred-tools', 'available-codemode-tools'])
    const reattachedSnapshot = renderContextSnapshot(reassembled.assembly)
    assert.equal((reattachedSnapshot.match(/<available-deferred-tools>/g) ?? []).length, 1)
    assert.equal((reattachedSnapshot.match(/<available-codemode-tools>/g) ?? []).length, 1)
    assert.match(contextText(reassembled.assembly, 'available-codemode-tools'),
      /<available-codemode-tools>\nedit\nmcp__demo__one\n<\/available-codemode-tools>/)
    assert.doesNotMatch(reattachedSnapshot, /mcp_catalog|code-mode-sdk|interface ToolArgsMap/)
    again.detach()
  })

  test(`registry ${ptc ? 'PTC' : 'Native'}: Code Mode directory covers built-in, mixed and empty sets and mcp_catalog queries built-ins`, async t => {
    const policy = {
      settings: new Map([['read', { exposure: 'codemode' }]]),
      servers: new Map([['mcp__demo__', 'direct']]),
    }
    const { ctx, agent, policy: modePolicy, modes, step } = await fixture(t, {
      ptc, tools: ['read', 'mcp__demo__one', 'hidden'], policy,
    })
    const signal = new AbortController().signal

    // Pure built-in Code Mode: only the built-in binding name is listed.
    const first = await step(signal)
    assert.ok(first.toolStep.declarations.some(definition => definition.name === 'run_code'))
    assert.equal(contextText(first.assembly, 'available-codemode-tools'),
      '<available-codemode-tools>\nread\n</available-codemode-tools>')
    assert.doesNotMatch(renderContextSnapshot(first.assembly), /mcp__demo__one|mcp_catalog|code-mode-sdk|interface ToolArgsMap/)
    assert.equal(renderContextSnapshot(first.refreshed), renderContextSnapshot(first.assembly))

    // Mixed built-in and MCP Code Mode bindings share one sorted directory.
    modePolicy.servers.set('mcp__demo__', 'codemode')
    modes.update(modePolicy)
    const queryStep = await step(signal)
    assert.equal(contextText(queryStep.assembly, 'available-codemode-tools'),
      '<available-codemode-tools>\nmcp__demo__one\nread\n</available-codemode-tools>')
    assert.doesNotMatch(renderContextSnapshot(queryStep.assembly), /mcp_catalog|code-mode-sdk|interface ToolArgsMap/)

    // Execute a real run_code call through the host pipeline: mcp_catalog
    // must resolve built-in and MCP bindings pinned to the admitted step.
    const program = JSON.stringify({ calls: [
      { name: 'mcp_catalog', args: { name: 'read' } },
      { name: 'mcp_catalog', args: { query: 'read' } },
      { name: 'mcp_catalog', args: { query: 'demo' } },
      { name: 'mcp_catalog', args: { query: '' } },
    ] })
    const batch = await ctx.tools.execute({
      calls: [{
        type: 'tool-call', id: 'run-code-1', name: 'run_code',
        arguments: JSON.stringify({ code: program, description: 'Inspect Code Mode bindings' }),
      }],
      signal: new AbortController().signal,
      agent,
      toolStep: queryStep.toolStep,
    })
    const result = batch.results[0].result
    assert.equal(result.isError, false, result.isError ? result.error.message : '')
    const [detail, readQuery, demoQuery, all] = JSON.parse(result.value.logs.join(''))
    assert.equal(detail.tools[0].name, 'read')
    assert.deepEqual(detail.tools[0].inputSchema, { type: 'object', properties: {} })
    assert.deepEqual(detail.tools[0].outputSchema, { type: 'string' })
    assert.deepEqual(readQuery.tools.map(tool => tool.name), ['read'])
    assert.deepEqual(demoQuery.tools.map(tool => tool.name), ['mcp__demo__one'])
    assert.deepEqual(all.tools.map(tool => tool.name), ['mcp__demo__one', 'read'])

    // Empty directory: run_code is explicitly available but no Code Mode
    // bindings exist, so no directory tags and no cached snapshot remain.
    modePolicy.settings.set('read', { exposure: 'direct' })
    modePolicy.servers.set('mcp__demo__', 'direct')
    modePolicy.settings.set('run_code', { disabled: false })
    modes.update(modePolicy)
    const empty = await step(signal)
    assert.ok(empty.toolStep.declarations.some(definition => definition.name === 'run_code'))
    assert.equal(contextText(empty.assembly, 'available-codemode-tools'), '')
    assert.equal(renderContextSnapshot(empty.assembly), '')
    assert.equal(renderContextSnapshot(empty.refreshed), '')
  })
}
