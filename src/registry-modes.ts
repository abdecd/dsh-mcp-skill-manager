import { codeUsage, codemodeDirectory, directory, searchUsage, stepContext } from './tool-context.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools'
import type { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import type { Agent, AgentModes, ModePolicy, discover, discoveryTool, allowedModes } from './code-mode.ts'
import type { Exposure, BuiltinItem } from './shared.ts'

type Helpers = { discover: typeof discover; discoveryTool: typeof discoveryTool; allowedModes: typeof allowedModes }
type View = Pick<ToolRegistry, 'get' | 'getAll'>
interface Slot { current?: View }
const slotKey = Symbol.for('dsh-mcp-skill-manager.registry.v1')
const searchName = 'tool_search', scriptName = 'run_code', catalogName = 'mcp_catalog'

/** Keep the shell agent-owned: disposing setRoot would leave an unavailable root.
 * Only read the inherited *base* registry, never ctx.tools.getAll inside a root.
 * The host router, step admission, approval and dispatch stay in ToolsService. */
export async function loadRegistryModes(ctx: Context, helpers: Helpers) {
  const loader = ctx.get('loader')
  if (typeof loader?.import !== 'function') return
  const [pipeline, ptc, scope] = await Promise.all([
    loader.import('@deepseek-ai/dsh-tools/pipeline') as Promise<typeof import('@deepseek-ai/dsh-tools/pipeline')>,
    loader.import('@deepseek-ai/dsh-tool-registry-ptc') as Promise<typeof import('@deepseek-ai/dsh-tool-registry-ptc')>,
    loader.import('@deepseek-ai/dsh-scope') as Promise<typeof import('@deepseek-ai/dsh-scope')>,
  ])
  const { discover, discoveryTool, allowedModes } = helpers
  return (agent: Agent, initial: ModePolicy): AgentModes | undefined => {
    const owner = agent as Agent & { [slotKey]?: Slot }
    const tools = agent.ctx.get('tools') as unknown as { selectBaseRoot(scope?: object): ToolRegistry; setRoot(root: ToolRegistry): () => void }
    const prompt = agent.ctx.get('systemPrompt')
    if (!prompt || scope.scopeOf(agent.ctx) !== agent || typeof tools?.selectBaseRoot !== 'function' ||
        agent.ctx.get('ptcRuntime')?.language !== 'typescript') return
    const inherited = (): ToolRegistry => tools.selectBaseRoot(scope.scopeParentOf(agent))
    const isPtc = (root: ToolRegistry): root is PtcToolRegistry => root.constructor === ptc.PtcToolRegistry
    const supported = (root: ToolRegistry): boolean => root.constructor === pipeline.NativeToolRegistry || isPtc(root)
    if (!supported(inherited()) || (!owner[slotKey] && tools.selectBaseRoot(agent) !== inherited())) return
    const defaultExposure = (): Exposure => isPtc(inherited()) ? 'codemode' : 'direct'
    const definitions = (): readonly ToolDefinition[] => {
      const root = inherited()
      if (!supported(root)) return []
      if (isPtc(root)) return root.bindings(agent)
      // A native listing may contain ambiguous candidates. Refuse conflicting
      // definitions rather than silently choosing the first registration.
      const defs = root.getAll(agent)
      if (new Set(defs.map(d => d.name)).size !== defs.length) {
        for (const d of defs) root.get(d.name, agent)
      }
      return defs
    }
    if (definitions().some(d => d.name === searchName || d.name === catalogName)) return
    let policy = initial
    const enabled = (name: string) => !policy.settings.get(name)?.disabled
    const mode = (name: string): Exposure => {
      if (name.startsWith('mcp__')) {
        for (const [prefix, exposure] of policy.servers) if (name.startsWith(prefix)) return exposure
      }
      const choice = policy.settings.get(name)?.exposure ?? defaultExposure()
      return allowedModes(name).includes(choice) ? choice : 'direct'
    }
    const unlocked = new Map<string, ToolDefinition>()
    const eligible = (defs: readonly ToolDefinition[], target: Exposure) => defs.filter(d => enabled(d.name) && mode(d.name) === target)
    const available = (defs: readonly ToolDefinition[]) => enabled(scriptName) &&
      (policy.settings.get(scriptName)?.disabled === false || defaultExposure() === 'codemode' || eligible(defs, 'codemode').length > 0)
    const search = discoveryTool(searchName, searchUsage, async (args, exec) => {
      if (exec.agent !== agent) throw new Error('Wrong tool scope')
      const deferred = eligible(definitions(), 'deferred')
      const result = discover(args, deferred, true)
      for (const item of result.tools) unlocked.set(item.name, deferred.find(d => d.name === item.name)!)
      return result
    }) as ToolDefinition
    // Release program listeners and pending calls on plugin reload, while
    // retaining only the forwarding root for the lifetime of this Agent.
    const lifetime = scope.createScope(agent.ctx, agent)
    const format = agent.ctx.get('ptcRuntime')?.programFormat ?? 'function-body'
    const code = format === 'function-body' ? 'the body of an async TypeScript function' : 'a TypeScript program'
    // The host appends its own execution instructions, working directory and
    // sandbox guidance to this capability description.
    const program = new ptc.PtcToolRegistry(lifetime.ctx, {
      name: scriptName, host: 'bound',
      description: `Execute ${code}. Provide code and a short description. ${codeUsage}`,
    })
    const catalog = discoveryTool(catalogName, 'Inspect Code Mode bindings by query or exact name.', async (args, exec) => {
      if (exec.agent !== agent) throw new Error('Wrong tool scope')
      const step = (exec as { toolStep?: ToolStep }).toolStep
      const current = new Set(eligible(definitions(), 'codemode'))
      return discover(args, program.bindings(agent, step).filter(d => current.has(d)), false)
    }) as ToolDefinition
    const bindings = (viewer?: object) => {
      if (viewer !== agent || owner[slotKey]?.current !== view || !enabled(scriptName)) return []
      const defs = eligible(definitions(), 'codemode')
      return defs.some(d => d.name === catalogName) ? defs : [...defs, catalog]
    }
    program.include({ getAll: bindings, get: (name, viewer) => bindings(viewer).find(d => d.name === name) })
    const entries = () => {
      const defs = definitions()
      const direct = defs.filter(d => enabled(d.name) && (mode(d.name) === 'direct' ||
        (mode(d.name) === 'deferred' && enabled(searchName) && unlocked.get(d.name) === d)))
      if (enabled(searchName) && !defs.some(d => d.name === searchName) && eligible(defs, 'deferred').length) direct.push(search)
      if (available(defs)) direct.push(...program.getAll())
      return direct
    }
    const view: View = { getAll: entries, get: name => entries().find(d => d.name === name) }
    if (!owner[slotKey]) {
      const slot: Slot = {}
      const select = (viewer?: object) => viewer === agent && slot.current && supported(inherited()) ? slot.current : inherited()
      // The inherited root already includes live, scoped registrations. Don't
      // include them a second time or they would also appear as direct tools.
      const shell: ToolRegistry = {
        include: () => () => {},
        register: () => { throw new Error('Register through ctx.tools') },
        getAll: viewer => select(viewer).getAll(viewer),
        get: (name, viewer) => select(viewer).get(name, viewer),
      }
      tools.setRoot(shell)
      owner[slotKey] = slot
    }
    const slot = owner[slotKey]
    const order = prompt.getContextOrder('WORKING_DIRECTORY')
    const active = () => slot.current === view && supported(inherited())
    const register = (name: string, offset: number, render: (step: ToolStep) => string) =>
      prompt.context(stepContext<ToolStep>(name, order + offset, agent, active,
        ({ toolStep }) => toolStep as ToolStep | undefined,
        step => step.agent === agent ? render(step) : ''))
    const removeSearch = register('available-deferred-tools', 1, step => {
      if (!step.declarations.some(d => d === search || d.origin === search)) return ''
      return directory('available-deferred-tools', eligible(definitions(), 'deferred'))
    })
    // PTC pins these bindings per step for both the prompt and execution.
    // The directory lists every Code Mode binding (MCP and built-in) by name;
    // mcp_catalog is an always-available helper inside the program, not a binding
    // to advertise as callable, and schemas stay out of the prompt.
    const admitted = (step: ToolStep) => program.declaredBy(step) ? program.bindings(agent, step) : []
    const removeCodemode = register('available-codemode-tools', 2, step => codemodeDirectory(admitted(step)))
    slot.current = view
    return {
      defaultExposure,
      detach() {
        if (slot.current === view) delete slot.current
        removeCodemode(); removeSearch()
        void lifetime.dispose().catch(error => console.warn('[dsh-mcp-skill-manager] PTC cleanup failed:', error))
      },
      update(next) {
        policy = next
        for (const name of unlocked.keys()) if (!enabled(name) || !enabled(searchName) || mode(name) !== 'deferred') unlocked.delete(name)
      },
      builtins() {
        const defs = definitions()
        const items: BuiltinItem[] = defs.filter(d => !d.name.startsWith('mcp__') && d.name !== searchName && d.name !== scriptName)
          .map(d => ({ id: d.name, name: d.name, description: d.description, enabled: enabled(d.name), exposure: mode(d.name), modes: allowedModes(d.name) }))
        for (const [id, description] of [[searchName, '搜索按需加载的工具'], [scriptName, '运行脚本并调用 Code Mode 工具']] as const) {
          items.push({ id, name: id, description, enabled: id === scriptName ? available(defs) : enabled(id), exposure: 'direct', modes: ['direct'] })
        }
        return items
      },
    }
  }
}
