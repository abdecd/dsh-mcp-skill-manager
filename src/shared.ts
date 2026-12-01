/**
 * Shared types and RPC contract for dsh-mcp-skill-manager.
 */

export const RPC_CHANNEL = '/mcp-skill-manager'

export type SkillScope = 'project' | 'global'
export type SkillSource = 'project-dsh' | 'project-agents' | 'user-dsh' | 'user-agents' | 'custom'

export interface SkillItem {
  id: string
  name: string
  description: string
  scope: SkillScope
  source: SkillSource
  enabled: boolean
  path: string
  parentDir: string
  filename: string
  isBundle: boolean
  whenToUse?: string | undefined
}

export type McpScope = 'project' | 'profile' | 'global'

export interface McpItem {
  id: string
  serverName: string
  name: string
  transport: string
  exposure?: Exposure | undefined
  command?: string | undefined
  args?: string[] | undefined
  url?: string | undefined
  enabled: boolean
  scope: McpScope
  configPath?: string | undefined
}

export interface ManagerData {
  projectRoot: string | null
  projectSkills: SkillItem[]
  globalSkills: SkillItem[]
  projectMcps: McpItem[]
  builtinTools: BuiltinItem[]
  modesAvailable: boolean
  defaultExposure: Exposure
  globalMcps: McpItem[]
}

export interface ToggleSkillPayload {
  path: string
  parentDir: string
  filename: string
  isBundle: boolean
  enabled: boolean
  sessionId?: string | undefined
}

export interface ToggleMcpPayload {
  id: string
  serverName?: string | undefined
  enabled: boolean
  scope?: McpScope | undefined
  configPath?: string | undefined
  sessionId?: string | undefined
}

export interface OpenFolderPayload {
  path: string
}

export type RpcResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: string; message: string; details: Record<string, any> } }

/**
 * Sort items so that enabled items appear first, while preserving relative order (stable sort).
 */
export function sortByEnabled<T extends { enabled: boolean }>(items: T[]): T[] {
  const enabled: T[] = []
  const disabled: T[] = []
  for (const item of items) {
    if (item.enabled) {
      enabled.push(item)
    } else {
      disabled.push(item)
    }
  }
  return [...enabled, ...disabled]
}

export const exposures = ['direct', 'deferred', 'codemode'] as const
export type Exposure = typeof exposures[number]
export function isExposure(value: unknown): value is Exposure {
  return exposures.some(mode => mode === value)
}

export interface BuiltinItem {
  id: string
  name: string
  description: string
  enabled: boolean
  exposure: Exposure
  modes?: readonly Exposure[]
}
