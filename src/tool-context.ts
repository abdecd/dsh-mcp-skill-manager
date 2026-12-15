export const searchUsage = 'Load a tool from <available-deferred-tools> by exact name (name) or keyword (query). Matches become directly callable on the next step.'

export const codeUsage = 'Inside run_code, call every tool only through the `tools` namespace; Code Mode bindings listed in <available-codemode-tools> are not directly callable. mcp_catalog searches both MCP and built-in Code Mode bindings: inspect input and output schemas with inspect(await tools["mcp_catalog"]({name:"tool-name"})), or search by keyword with await tools["mcp_catalog"]({query:"keyword"}). Call bindings with bracket notation: await tools["tool-name"](args) — brackets are required for dynamic names such as hyphenated MCP tools. Show selected results and images with inspect(...values).'

export const pythonCodeUsage = 'Inside run_code, call every tool only through the tools namespace; Code Mode bindings listed in <available-codemode-tools> are not directly callable. mcp_catalog searches both MCP and built-in Code Mode bindings: inspect input and output schemas with inspect(await tools["mcp_catalog"]({"name":"tool-name"})), or search by keyword with await tools["mcp_catalog"]({"query":"keyword"}). Call bindings with bracket notation: await tools["tool-name"](args). Show selected results with inspect(...values).'

export function codeUsageFor(language?: string) {
  return language === 'python' ? pythonCodeUsage : codeUsage
}

export function appendUsage(description: string | undefined, usage: string) {
  const base = description?.trim()
  return base ? `${base} ${usage}` : usage
}

export function directory(tag: string, defs: readonly { name: string }[]) {
  const names = defs.map(d => d.name).sort()
  return names.length ? [`<${tag}>`, ...names, `</${tag}>`].join('\n') : ''
}

export function codemodeDirectory(defs: readonly { name: string }[]) {
  return directory('available-codemode-tools', defs.filter(d => d.name !== 'mcp_catalog'))
}

/** Fields carried by the host's assembly context that identify the admitted step. */
export interface StepContextFields {
  scope?: object
  signal?: AbortSignal
  toolStep?: unknown
  toolSet?: unknown
}

// DSH assembles with the admitted step, then refreshes with only scope and
// the turn signal. Replace even empty snapshots on each step in the turn.
export function stepContext<T>(
  name: string,
  order: number,
  agent: object,
  active: () => boolean,
  pick: (fields: StepContextFields) => T | undefined,
  render: (step: T) => string,
) {
  const snapshots = new WeakMap<AbortSignal, string>()
  return {
    name,
    order,
    required: true,
    interpolate: false,
    text(fields: StepContextFields) {
      if (fields.scope !== agent || !active()) return ''
      const step = pick(fields)
      if (step === undefined) return fields.signal ? snapshots.get(fields.signal) ?? '' : ''
      const text = render(step)
      if (fields.signal) snapshots.set(fields.signal, text)
      return text
    },
  }
}
