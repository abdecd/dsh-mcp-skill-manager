import { loadRegistryModes } from './registry-modes.ts'
import type { Context } from '@deepseek-ai/cordis'
import { exposures, type BuiltinItem, type Exposure } from './shared.ts'
import type { ToolSettings } from './tool-settings.ts'

// DSH supplies these services at runtime. Keep older hosts able to load the manager.
interface Definition {
  name: string
  description: string
  parameters: object
  deferLoading?: true
  output: { schema: object }
}
type ToolMap = ReadonlyMap<string, Definition>
interface StepSet { view(agent: Agent): ToolMap }
interface Execution {
  agent: Agent
  toolSet?: StepSet
}
export interface Agent {
  ctx: Context
  session: { id: string; header: { cwd?: string } }
}
export interface ModePolicy {
  settings: ToolSettings
  servers: Map<string, Exposure>
}
export interface AgentModes {
  defaultExposure(): Exposure
  builtins(): BuiltinItem[]
  update(policy: ModePolicy): void
  detach(): void
}

const catalogName = 'mcp_catalog'
const searchName = 'tool_search'
const scriptName = 'run_code'
const pageSize = 16
export function allowedModes(name: string): readonly Exposure[] {
  if (name === searchName || name === scriptName || name === 'skill') return ['direct']
  if (name === 'read_image' || name === 'read_video') return ['direct', 'deferred']
  return exposures
}

export function discoveryTool(name: string, description: string, execute: (args: unknown, exec: Execution) => Promise<unknown>) {
  return {
    name, description,
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { query: { type: 'string' }, name: { type: 'string' }, offset: { type: 'integer' } },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          tools: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' }, description: { type: 'string' }, inputSchema: {}, outputSchema: {},
              },
              required: ['name', 'description'],
            },
          },
          nextOffset: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
        }, required: ['tools', 'nextOffset'],
      },
      render: (_args: unknown, result: unknown) => [{ type: 'text', text: JSON.stringify(result) }],
    }, execute,
  }
}

export function discover(args: unknown, entries: Definition[], includeSchemas: boolean) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected a tool query')
  const { name: rawName, query = '', offset = 0 } = args as Record<string, unknown>
  if (rawName !== undefined && typeof rawName !== 'string') throw new Error('Expected a tool name')
  const name = rawName?.trim() || undefined
  if (typeof query !== 'string' || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('Expected a string query and a non-negative integer offset')
  }
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const matches = entries.filter(tool => {
    if (name !== undefined) return tool.name === name
    const text = (tool.name + ' ' + tool.description).toLowerCase()
    return terms.every(term => text.includes(term))
  }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  if (name !== undefined && !matches.length) throw new Error('Unknown tool in this step')
  return {
    tools: matches.slice(offset, offset + pageSize).map(tool => name !== undefined || includeSchemas
      ? { name: tool.name, description: tool.description, inputSchema: tool.parameters, outputSchema: tool.output.schema }
      : { name: tool.name, description: tool.description.slice(0, 240) }),
    nextOffset: offset + pageSize < matches.length ? offset + pageSize : null,
  }
}

// setExecutor leaves a tombstone when disposed. Keep its delegating shell agent-owned so
// unloading/reloading the manager restores the inherited preset, including later preset switches.
const shellKey = Symbol.for('dsh-mcp-skill-manager.executor')
interface Executor {
  sections?: readonly { name: string; order: number; text: string | ((defs: Definition[]) => string) }[]
  describe(defs: Definition[]): any
  execute(input: any): Promise<any>
}
interface LegacyRegistry {
  selectExecutor(parent: object): Executor
  setExecutor(executor: Executor): void
  definitions(agent: Agent): Definition[]
  executable(name: string, agent: Agent): Definition | undefined
  setRoot?: unknown
  getAll?: unknown
  selectBaseRoot?: unknown
}
interface LegacyPrompt {
  getSectionOrder(name: string): number
  getContextOrder(name: string): number
  context(entry: {name: string; order: number; required: boolean; interpolate: boolean; text: (args: { scope?: Agent; toolSet?: StepSet; signal?: AbortSignal }) => string}): () => void
}
interface Shell { current?: Executor }
function bindExecutor(agent: Agent, inherited: () => Executor, executor: Executor) {
  const owner = agent as Agent & { [shellKey]?: Shell }
  let shell = owner[shellKey]
  if (!shell) {
    shell = {}
    const slot = shell
    const active = () => slot.current ?? inherited()
    const prompt = agent.ctx.get('systemPrompt') as unknown as LegacyPrompt
    ;(agent.ctx.get('tools') as unknown as LegacyRegistry).setExecutor({
      describe: (defs: Definition[]) => active().describe(defs),
      execute: (input: any) => active().execute(input),
      sections: ([['tools:ptc-only', 'PTC_ONLY'], ['tools:sdk', 'TOOLS_SDK']] as const).map(([name, order]) => ({
        name, order: prompt.getSectionOrder(order), interpolate: false,
        text: (defs: Definition[]) => {
          const section = active().sections?.find(item => item.name === name)
          return typeof section?.text === 'function' ? section.text(defs) : section?.text ?? ''
        },
      })),
    })
    owner[shellKey] = shell
  }
  shell.current = executor
  return () => { if (shell.current === executor) delete shell.current }
}

/** Compose the host's guarded Native pipeline and PTC transport around one Agent's admitted tools. */
export async function loadModeRuntime(ctx: Context) {
  const registry = ctx.get('tools') as unknown as LegacyRegistry
  if (typeof registry?.setRoot === 'function' && typeof registry.getAll === 'function') {
    // rc.1 has no public parent-root accessor. Never replace an unknown preset.
    if (typeof registry.selectBaseRoot !== 'function') return
    return loadRegistryModes(ctx, { discover, discoveryTool, allowedModes })
  }
  if (typeof registry?.selectExecutor !== 'function') return
  const loader = ctx.get('loader')
  if (typeof loader?.import !== 'function') return
  const [ptcModule, nativeModule, pipelineModule, scopeModule] = await Promise.all([
    loader.import('@deepseek-ai/dsh-tool-executor-ptc'), loader.import('@deepseek-ai/dsh-tool-executor-native'),
    loader.import('@deepseek-ai/dsh-tools/pipeline'), loader.import('@deepseek-ai/dsh-scope'),
  ])
  // DSH 0.2.2 exposes the model schema publicly but keeps its transport definition executor-owned.
  // Check the compatibility seam before installing anything on a session.
  if (typeof ptcModule.PtcExecutor?.prototype.requirePtcTransport !== 'function') return
  const ptc = new ptcModule.PtcExecutor(ctx)
  return (agent: Agent, initial: ModePolicy): AgentModes | undefined => {
    const inherited = () => registry.selectExecutor(scopeModule.scopeParentOf(agent))
    const supported = () => inherited() instanceof nativeModule.NativeToolExecutor || inherited() instanceof ptcModule.PtcExecutor
    if (!supported()) return
    let policy = initial
    const unlocked = new Map<string, Definition>()
    const newlyDiscovered = new WeakMap<StepSet, Set<string>>()
    const defaultExposure = (): Exposure => inherited() instanceof ptcModule.PtcExecutor ? 'codemode' : 'direct'
    const setting = (name: string) => policy.settings.get(name)
    const mode = (name: string): Exposure => {
      if (name.startsWith('mcp__')) {
        for (const [prefix, exposure] of policy.servers) if (name.startsWith(prefix)) return exposure
      }
      const selected = setting(name)?.exposure ?? defaultExposure()
      return allowedModes(name).includes(selected) ? selected : 'direct'
    }
    const enabled = (name: string) => !setting(name)?.disabled
    const eligible = (defs: Definition[], target: Exposure) => defs.filter(d => enabled(d.name) && mode(d.name) === target)
    const view = (scope: Agent, set?: StepSet): ToolMap => {
      if (scope !== agent) return new Map()
      if (set) return set.view(agent)
      // Outside a model step, only unconditional registrations are executable.
      const defs: Definition[] = registry.definitions(agent)
      return new Map(defs.filter(d => registry.executable(d.name, agent) === d).map(d => [d.name, d]))
    }
    const catalog = discoveryTool(catalogName, 'List or search Code Mode tools with {query, offset}; inspect input/output schemas with {name}.', async (args, exec) => {
      const visible = view(exec.agent, exec.toolSet)
      return discover(args, eligible([...visible.values()].filter(d => d !== catalog), 'codemode'), false)
    })
    const search = discoveryTool(searchName, 'Load a tool from <available-deferred-tools> by passing its exact name in the name field, or search by query. Matches become directly callable on the next step.', async (args, exec) => {
      const visible = view(exec.agent, exec.toolSet)
      const result = discover(args, eligible([...visible.values()], 'deferred'), true)
      const justFound = exec.toolSet ? newlyDiscovered.get(exec.toolSet) ?? new Set<string>() : undefined
      for (const { name } of result.tools) {
        const definition = visible.get(name)!
        if (unlocked.get(name) !== definition) justFound?.add(name)
        unlocked.set(name, definition)
      }
      if (exec.toolSet && justFound) newlyDiscovered.set(exec.toolSet, justFound)
      return result
    })
    const scriptAvailable = (defs: Definition[]) => {
      const disabled = setting(scriptName)?.disabled
      return disabled === undefined ? defaultExposure() === 'codemode' || eligible(defs, 'codemode').length > 0 : !disabled
    }
    const scriptProvider = () => inherited() instanceof ptcModule.PtcExecutor ? inherited() : ptc
    const transport = () => {
      const original = scriptProvider().requirePtcTransport()
      return {
        ...original,
        execute: (args: unknown, exec: Execution) => original.execute(args, { ...exec, toolSet: {
          view(scope: Agent) {
            const admitted = view(scope, exec.toolSet)
            const bindings = new Map(eligible([...admitted.values()], 'codemode').map(d => [d.name, d]))
            if (scope === agent && enabled(scriptName)) bindings.set(catalogName, catalog)
            else bindings.clear()
            return bindings
          },
        } }),
      }
    }
    const direct = (definition: Definition, set?: StepSet) => {
      const name = definition.name
      if (!enabled(name)) return false
      const exposure = mode(name)
      if (exposure === 'direct') return true
      return exposure === 'deferred' && unlocked.get(name) === definition && !(set && newlyDiscovered.get(set)?.has(name))
    }
    const pipeline = new pipelineModule.ToolExecutionPipeline(ctx, {
      get(name: string, scope: Agent, set?: StepSet) {
        const visible = view(scope, set)
        if (scope !== agent) return
        if (name === scriptName) return scriptAvailable([...visible.values()]) ? transport() : undefined
        if (name === searchName) return enabled(name) && eligible([...visible.values()], 'deferred').length ? search : undefined
        const d = visible.get(name)
        return d && direct(d, set) ? d : undefined
      },
    })
    const project = (tool: Definition) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })
    const sdkText = (defs: Definition[]) => {
      if (!scriptAvailable(defs)) return ''
      const bindings = eligible(defs, 'codemode')
      const listed = [...bindings.filter(d => !d.name.startsWith('mcp__')), catalog]
      const schemas = listed.map(d => ({ ...project(d), output: d.output.schema }))
      const runtime = agent.ctx.get('ptcRuntime')
      const text = runtime?.language === 'python' ? ptcModule.renderToolsSdkPy(schemas) : ptcModule.renderToolsSdk(schemas, runtime?.programFormat)
      const names = bindings.map(d => d.name).filter(name => name.startsWith('mcp__')).sort()
      const directory = names.length ? ['<available-codemode-mcp-tools>', ...names, '</available-codemode-mcp-tools>'].join('\n') : ''
      return [text, directory, 'Inside run_code use mcp_catalog to inspect a binding by name, then call it through tools.'].filter(Boolean).join('\n\n')
    }
    const executor: Executor = {
      describe(defs) {
        const schemas = defs.filter(d => direct(d)).map(project)
        if (enabled(searchName) && eligible(defs, 'deferred').length) schemas.push(project(search))
        if (scriptAvailable(defs)) schemas.push(...scriptProvider().describe([]).schemas)
        return { schemas, knownNames: [...defs.map(d => d.name), searchName, scriptName] }
      },
      execute: input => pipelineModule.executeToolBatch(input, pipeline, () => 10),
    }
    // Preserve nonstandard preset executors when the host rebinds a blank session.
    const active = () => supported() ? executor : inherited()
    const detach = bindExecutor(agent, inherited, {
      get sections() { return active().sections ?? [] },
      describe: defs => active().describe(defs),
      execute: input => active().execute(input),
    })
    const prompt = agent.ctx.get('systemPrompt') as unknown as LegacyPrompt
    function registerToolContext(name: string, order: number, render: (defs: Definition[]) => string) {
      // DSH refreshes the context with the same signal but without the admitted tool set.
      const snapshots = new WeakMap<AbortSignal, string>()
      return prompt.context({
        name, order, required: true, interpolate: false,
        text: ({ scope, toolSet, signal }: { scope?: Agent; toolSet?: StepSet; signal?: AbortSignal }) => {
          if (scope !== agent || !supported()) return ''
          if (!toolSet) return signal ? snapshots.get(signal) ?? '' : ''
          const text = render([...toolSet.view(agent).values()])
          if (signal) snapshots.set(signal, text)
          return text
        },
      })
    }
    const order = prompt.getContextOrder('WORKING_DIRECTORY')
    const removeDirectory = registerToolContext('available-deferred-tools', order + 1, defs => {
      if (!enabled(searchName)) return ''
      const names = eligible(defs, 'deferred').map(d => d.name).sort()
      return names.length ? ['<available-deferred-tools>', ...names, '</available-deferred-tools>'].join('\n') : ''
    })
    const removeSdk = registerToolContext('code-mode-sdk', order + 2, sdkText)
    return {
      detach() { removeSdk(); removeDirectory(); detach() },
      defaultExposure,
      update(next) {
        policy = next
        for (const name of unlocked.keys()) {
          if (!enabled(name) || mode(name) !== 'deferred' || !enabled(searchName)) unlocked.delete(name)
        }
      },
      builtins() {
        const defs: Definition[] = registry.definitions(agent)
        const items = defs.filter(d => !d.name.startsWith('mcp__') && d.name !== searchName && d.name !== scriptName)
          .map(d => ({ id: d.name, name: d.name, description: d.description, enabled: enabled(d.name), exposure: mode(d.name), modes: allowedModes(d.name) }))
        const entries = [[searchName, '搜索按需加载的工具'], [scriptName, '运行脚本并调用 Code Mode 工具']] as const
        const special: BuiltinItem[] = entries.map(([name, description]) => ({
          id: name, name, description, enabled: name === scriptName ? scriptAvailable(defs) : enabled(name), exposure: 'direct', modes: ['direct'],
        }))
        return [...items, ...special]
      },
    }
  }
}
