import type { Context } from '@deepseek-ai/cordis'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { loadModeRuntime, type Agent, type AgentModes } from './code-mode.ts'
import { modeEntry, readSettings, updateSetting, type ToolSettings } from './tool-settings.ts'
import { parseDocument, parse as parseYaml, isSeq, isMap, type YAMLMap } from 'yaml'
import {
  RPC_CHANNEL,
  sortByEnabled,
  isExposure,
  type Exposure,
  type ManagerData,
  type McpItem,
  type McpScope,
  type RpcResult,
  type SkillItem,
  type SkillScope,
  type SkillSource,
  type ToggleMcpPayload,
  type ToggleSkillPayload,
} from './shared.ts'

export { sortByEnabled } from './shared.ts'
export const name = 'mcp-skill-manager'
// RPC registration delegates to the Host web server through Connection.rpc.
export const inject = ['connection', 'webServer']

/** Match the filesystem Skill provider's nearest .git root rule. */
async function findSkillProjectRoot(cwd: string): Promise<string> {
  let current = cwd
  while (true) {
    try {
      await fs.promises.stat(path.join(current, '.git'))
      return current
    } catch {}
    const parent = path.dirname(current)
    if (parent === current) return cwd
    current = parent
  }
}

/** Extract YAML frontmatter metadata from markdown */
function parseFrontmatter(content: string): { name?: string | undefined; description?: string | undefined; whenToUse?: string | undefined } {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match || !match[1]) return {}
  try {
    const parsed = parseYaml(match[1])
    if (parsed && typeof parsed === 'object') {
      return {
        name: typeof parsed.name === 'string' ? parsed.name : undefined,
        description: typeof parsed.description === 'string' ? parsed.description : undefined,
        whenToUse: typeof parsed.whenToUse === 'string' ? parsed.whenToUse : undefined,
      }
    }
  } catch {}
  return {}
}

/** Scan one folder for skills (directories with SKILL.md or flat .md files) */
async function scanDirectory(
  dirPath: string,
  enabled: boolean,
  scope: SkillScope,
  source: SkillSource,
  parentDir: string,
): Promise<SkillItem[]> {
  const items: SkillItem[] = []
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === '.system' || entry.name === 'skills-disable' || entry.name === 'skill-disable' || entry.name === '.git') continue

      // Follow links for classification only; keep the entry path for toggling.
      const kind = entry.isSymbolicLink()
        ? await fs.promises.stat(path.join(dirPath, entry.name)).catch(() => null)
        : entry
      if (!kind) continue

      if (kind.isDirectory()) {
        const skillMdPath = path.join(dirPath, entry.name, 'SKILL.md')
        let name = entry.name
        let description = ''
        let whenToUse: string | undefined

        try {
          const content = await fs.promises.readFile(skillMdPath, 'utf8')
          const fm = parseFrontmatter(content)
          if (fm.name) name = fm.name
          if (fm.description) description = fm.description.trim()
          if (fm.whenToUse) whenToUse = fm.whenToUse.trim()
        } catch {
          // SKILL.md not found or unreadable, still include folder
        }

        items.push({
          id: `${scope}:${source}:${entry.name}`,
          name,
          description,
          whenToUse,
          scope,
          source,
          enabled,
          path: path.join(dirPath, entry.name),
          parentDir,
          filename: entry.name,
          isBundle: true,
        })
      } else if (kind.isFile() && entry.name.endsWith('.md')) {
        const filePath = path.join(dirPath, entry.name)
        let name = entry.name.slice(0, -3)
        let description = ''
        let whenToUse: string | undefined

        try {
          const content = await fs.promises.readFile(filePath, 'utf8')
          const fm = parseFrontmatter(content)
          if (fm.name) name = fm.name
          if (fm.description) description = fm.description.trim()
          if (fm.whenToUse) whenToUse = fm.whenToUse.trim()
        } catch {}

        items.push({
          id: `${scope}:${source}:${name}`,
          name,
          description,
          whenToUse,
          scope,
          source,
          enabled,
          path: filePath,
          parentDir,
          filename: entry.name,
          isBundle: false,
        })
      }
    }
  } catch {
    // Directory doesn't exist
  }
  return items
}

/** Collect skills for a given parent directory (e.g. <root>/.agents or ~/.dsh) */
async function collectSkillsForParent(
  parentDir: string,
  scope: SkillScope,
  source: SkillSource,
): Promise<SkillItem[]> {
  const activeDir = path.join(parentDir, 'skills')
  const disabledDir = path.join(parentDir, 'skills-disable')
  const legacyDisabledDir = path.join(parentDir, 'skill-disable')
  const nestedDisabledDir = path.join(parentDir, 'skills', 'skills-disable')

  const [activeItems, disabledItems, legacyDisabledItems, nestedDisabledItems] = await Promise.all([
    scanDirectory(activeDir, true, scope, source, parentDir),
    scanDirectory(disabledDir, false, scope, source, parentDir),
    scanDirectory(legacyDisabledDir, false, scope, source, parentDir),
    scanDirectory(nestedDisabledDir, false, scope, source, parentDir),
  ])

  // Merge and deduplicate by filename
  const map = new Map<string, SkillItem>()
  for (const item of activeItems) map.set(item.filename, item)
  for (const item of disabledItems) {
    if (!map.has(item.filename)) map.set(item.filename, item)
  }
  for (const item of legacyDisabledItems) {
    if (!map.has(item.filename)) map.set(item.filename, item)
  }
  for (const item of nestedDisabledItems) {
    if (!map.has(item.filename)) map.set(item.filename, item)
  }

  return Array.from(map.values())
}

/** Normalize a skill parent for duplicate detection across project/global scopes. */
function skillParentKey(parentDir: string): string {
  const resolved = path.resolve(parentDir)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export interface AllowedPatchPaths {
  profilePatchPath?: string | undefined
  globalPatchPath: string
  globalAgentsMcpPath?: string | undefined
  projectConfigPaths?: string[] | undefined
  projectRoot?: string | undefined
  workspaceRoots?: string[] | undefined
}

/** Determine server-derived allowed patch paths from ProfileContext and environment. */
export function getAllowedPatchPaths(
  ctx: Context,
  dshHome: string,
  projectRoot?: string,
  agentsHome?: string,
  workspaceRoots?: string[],
): AllowedPatchPaths {
  const profileContext = ctx.get('profileContext') as {
    patchPath?: string
    home?: string
    dir?: string
    name?: string
  } | undefined

  const globalPatchPath = path.resolve(path.join(profileContext?.home || dshHome, 'cordis.patch.yml'))
  const rawProfilePatchPath = profileContext?.patchPath ? path.resolve(profileContext.patchPath) : undefined
  const profilePatchPath =
    rawProfilePatchPath && rawProfilePatchPath !== globalPatchPath ? rawProfilePatchPath : undefined

  const resolvedAgentsHome = agentsHome || process.env.DSH_AGENTS_HOME || path.join(os.homedir(), '.agents')
  const globalAgentsMcpPath = path.resolve(path.join(resolvedAgentsHome, 'mcp.json'))

  let projectConfigPaths: string[] | undefined
  let resolvedProjectRoot: string | undefined
  if (projectRoot) {
    resolvedProjectRoot = path.resolve(projectRoot)
    projectConfigPaths = [
      path.resolve(path.join(resolvedProjectRoot, '.agents', 'mcp.json')),
      path.resolve(path.join(resolvedProjectRoot, '.dsh', 'mcp.json')),
      path.resolve(path.join(resolvedProjectRoot, 'mcp.json')),
      path.resolve(path.join(resolvedProjectRoot, '.dsh', 'cordis.patch.yml')),
    ]
  }

  return {
    profilePatchPath,
    globalPatchPath,
    globalAgentsMcpPath,
    projectConfigPaths,
    projectRoot: resolvedProjectRoot,
    workspaceRoots: workspaceRoots ? workspaceRoots.map((w) => path.resolve(w)) : undefined,
  }
}

/** Read MCP definitions from a cordis.patch.yml file */
export async function readMcpsFromFile(
  cordisPatchPath: string,
  scope: McpScope,
): Promise<McpItem[]> {
  const mcps: McpItem[] = []
  try {
    const content = await fs.promises.readFile(cordisPatchPath, 'utf8')
    const doc = parseDocument(content)
    const contents = doc.contents
    if (isSeq(contents)) {
      for (const item of contents.items) {
        if (isMap(item)) {
          const insertSeq = item.get('insert')
          if (isSeq(insertSeq)) {
            for (const pluginItem of insertSeq.items) {
              if (isMap(pluginItem)) {
                const rawId = String(pluginItem.get('id') ?? '')
                const name = String(pluginItem.get('name') ?? '')
                const config = pluginItem.get('config')
                const isMcp =
                  name === '@deepseek-ai/dsh-mcp-client' ||
                  rawId.startsWith('mcp-') ||
                  (isMap(config) && config.has('serverName'))

                if (isMcp) {
                  const serverName = (isMap(config) && String(config.get('serverName') ?? '')) || rawId
                  const transport = (isMap(config) && String(config.get('transport') ?? '')) || 'stdio'
                  const command = (isMap(config) && config.has('command') ? String(config.get('command')) : undefined)
                  const url = (isMap(config) && config.has('url') ? String(config.get('url')) : undefined)
                  let args: string[] | undefined
                  if (isMap(config) && config.has('args')) {
                    const rawArgs = config.get('args')
                    if (isSeq(rawArgs)) {
                      args = rawArgs.items.map((it) => String(it))
                    }
                  }
                  const exposure = isMap(config) ? config.get('exposure') : undefined
                  const disabled = Boolean(pluginItem.get('disabled'))
                  mcps.push({
                    id: `${scope}:${rawId || serverName}`,
                    serverName,
                    name,
                    transport,
                    command,
                    args,
                    url,
                    ...(isExposure(exposure) ? { exposure } : {}),
                    enabled: !disabled,
                    scope,
                    configPath: path.resolve(cordisPatchPath),
                  })
                }
              }
            }
          }
        }
      }
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      console.warn(`[dsh-mcp-skill-manager] Failed to read ${cordisPatchPath}:`, err)
    }
  }
  return mcps
}

/** Read MCP definitions from a JSON file (e.g. .agents/mcp.json, .dsh/mcp.json, or mcp.json) */
export async function readMcpsFromJsonFile(
  filePath: string,
  scope: McpScope,
): Promise<McpItem[]> {
  const mcps: McpItem[] = []
  try {
    const content = await fs.promises.readFile(filePath, 'utf8')
    const json = JSON.parse(content)
    const servers =
      json?.mcpServers ||
      json?.servers ||
      (typeof json === 'object' && json !== null && !Array.isArray(json) && !json.command ? json : null)

    if (servers && typeof servers === 'object') {
      for (const [serverName, rawConfig] of Object.entries(servers)) {
        if (!rawConfig || typeof rawConfig !== 'object') continue
        const cfg = rawConfig as Record<string, any>
        const command = typeof cfg.command === 'string' ? cfg.command : undefined
        const url = typeof cfg.url === 'string' ? cfg.url : undefined
        const transport = typeof cfg.transport === 'string' ? cfg.transport : (url ? 'streamable-http' : 'stdio')
        let args: string[] | undefined
        if (Array.isArray(cfg.args)) {
          args = cfg.args.map((a) => String(a))
        }
        const disabled = cfg.disabled === true

        mcps.push({
          id: `${scope}:${serverName}`,
          serverName,
          name: serverName,
          transport,
          command,
          args,
          url,
          ...(isExposure(cfg.exposure) ? { exposure: cfg.exposure } : {}),
          enabled: !disabled,
          scope,
          configPath: path.resolve(filePath),
        })
      }
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      console.warn(`[dsh-mcp-skill-manager] Failed to read ${filePath}:`, err)
    }
  }
  return mcps
}

/** Collect project-level MCPs from .agents/mcp.json, .dsh/mcp.json, mcp.json, or .dsh/cordis.patch.yml */
export async function collectProjectMcps(
  projectRoot: string,
  ignorePaths?: Set<string>,
): Promise<McpItem[]> {
  const resolvedRoot = path.resolve(projectRoot)
  const candidates = [
    path.join(resolvedRoot, '.agents', 'mcp.json'),
    path.join(resolvedRoot, '.dsh', 'mcp.json'),
    path.join(resolvedRoot, 'mcp.json'),
    path.join(resolvedRoot, '.dsh', 'cordis.patch.yml'),
  ]

  const items: McpItem[] = []
  const seenNames = new Set<string>()

  for (const candidate of candidates) {
    const resolvedCandidate = path.resolve(candidate)
    if (ignorePaths && ignorePaths.has(resolvedCandidate)) {
      continue
    }

    let mcps: McpItem[] = []
    if (candidate.endsWith('.json')) {
      mcps = await readMcpsFromJsonFile(candidate, 'project')
    } else if (candidate.endsWith('.yml') || candidate.endsWith('.yaml')) {
      mcps = await readMcpsFromFile(candidate, 'project')
    }

    for (const mcp of mcps) {
      if (!seenNames.has(mcp.serverName)) {
        seenNames.add(mcp.serverName)
        items.push(mcp)
      }
    }
  }

  return items
}

/** Toggle an MCP's disabled property in a JSON file */
export async function toggleJsonMcp(
  filePath: string,
  payload: ToggleMcpPayload | (Omit<ToggleMcpPayload, 'enabled'> & { exposure: Exposure }),
): Promise<boolean> {
  const content = await fs.promises.readFile(filePath, 'utf8')
  const json = JSON.parse(content)
  const servers = json?.mcpServers || json?.servers || json

  const rawId = payload.id ? payload.id.replace(/^(project|profile|global):/, '') : ''
  const targetName = payload.serverName || rawId
  if (!targetName || !servers || typeof servers !== 'object' || !servers[targetName]) {
    throw new Error(`MCP server "${targetName}" not found in ${filePath}`)
  }

  const serverObj = servers[targetName]
  if ('exposure' in payload) {
    serverObj.exposure = payload.exposure
  } else if (payload.enabled) {
    delete serverObj.disabled
  } else {
    serverObj.disabled = true
  }

  await fs.promises.writeFile(filePath, JSON.stringify(json, null, 2) + '\n', 'utf8')
  return true
}

/** Toggle an MCP in a YAML cordis.patch.yml file */
async function toggleYamlMcp(
  candidatePath: string,
  payload: ToggleMcpPayload | (Omit<ToggleMcpPayload, 'enabled'> & { exposure: Exposure }),
  rawId: string,
): Promise<boolean> {
  const content = await fs.promises.readFile(candidatePath, 'utf8')
  const doc = parseDocument(content)
  const contents = doc.contents
  let modified = false

  if (isSeq(contents)) {
    for (const item of contents.items) {
      if (isMap(item)) {
        const insertSeq = item.get('insert')
        if (isSeq(insertSeq)) {
          for (const pluginItem of insertSeq.items) {
            if (isMap(pluginItem)) {
              const id = String(pluginItem.get('id') ?? '')
              const config = pluginItem.get('config')
              const serverName = isMap(config) ? String(config.get('serverName') ?? '') : ''
              if (
                (rawId && id === rawId) ||
                (payload.id && id === payload.id) ||
                (payload.serverName && (serverName === payload.serverName || id === payload.serverName))
              ) {
                if ('exposure' in payload) {
                  if (!isMap(config)) throw new Error('MCP 服务缺少 config')
                  ;(config as YAMLMap).set('exposure', payload.exposure)
                } else if (payload.enabled) {
                  // Activate: remove disabled property
                  (pluginItem as any).delete('disabled')
                } else {
                  // Deactivate: add disabled: true
                  (pluginItem as any).set('disabled', true)
                }
                modified = true
                break
              }
            }
          }
        }
      }
      if (modified) break
    }
  }

  if (modified) {
    await fs.promises.writeFile(candidatePath, doc.toString(), 'utf8')
    return true
  }
  return false
}

/** Toggle an MCP's disabled property in allowed files (JSON or YAML) */
export async function toggleMcp(
  allowedPaths: AllowedPatchPaths,
  payload: ToggleMcpPayload | (Omit<ToggleMcpPayload, 'enabled'> & { exposure: Exposure }),
): Promise<boolean> {
  await changeMcp(allowedPaths, payload)
  return true
}

async function changeMcp(
  allowedPaths: AllowedPatchPaths,
  payload: Parameters<typeof toggleMcp>[1],
): Promise<string> {
  const { profilePatchPath, globalPatchPath, globalAgentsMcpPath, projectConfigPaths, projectRoot, workspaceRoots } = allowedPaths

  // Strictly validate target path against server-derived allowlist
  let targetPath: string | undefined
  if (payload.configPath) {
    const resolvedPayloadPath = path.resolve(payload.configPath)
    const isGlobal =
      resolvedPayloadPath === globalPatchPath ||
      Boolean(globalAgentsMcpPath && resolvedPayloadPath === globalAgentsMcpPath)
    const isProfile = Boolean(profilePatchPath && resolvedPayloadPath === profilePatchPath)
    const isProjectConfig = Boolean(projectConfigPaths && projectConfigPaths.includes(resolvedPayloadPath))

    const isAllowedConfigName =
      resolvedPayloadPath.endsWith(`${path.sep}.agents${path.sep}mcp.json`) ||
      resolvedPayloadPath.endsWith(`${path.sep}.dsh${path.sep}mcp.json`) ||
      resolvedPayloadPath.endsWith(`${path.sep}mcp.json`) ||
      resolvedPayloadPath.endsWith(`${path.sep}.dsh${path.sep}cordis.patch.yml`)

    const isInsideProject = Boolean(
      projectRoot &&
      resolvedPayloadPath.startsWith(projectRoot + path.sep) &&
      isAllowedConfigName
    )
    const isInsideWorkspace = Boolean(
      workspaceRoots &&
      workspaceRoots.some((ws) => resolvedPayloadPath.startsWith(ws + path.sep)) &&
      isAllowedConfigName
    )

    if (!isGlobal && !isProfile && !isProjectConfig && !isInsideProject && !isInsideWorkspace) {
      throw new Error(`Forbidden: target config path is not an allowed profile, global patch, or project config file: ${payload.configPath}`)
    }

    // Verify consistency between scope and configPath to prevent functional mismatch
    if (payload.scope === 'profile' && (!profilePatchPath || resolvedPayloadPath !== profilePatchPath)) {
      throw new Error(`Invalid request: scope "profile" does not match configPath: ${payload.configPath}`)
    }
    if (payload.scope === 'global' && !isGlobal) {
      throw new Error(`Invalid request: scope "global" does not match configPath: ${payload.configPath}`)
    }
    if (payload.scope === 'project' && !isProjectConfig && !isInsideProject && !isInsideWorkspace) {
      throw new Error(`Invalid request: scope "project" does not match configPath: ${payload.configPath}`)
    }
    targetPath = resolvedPayloadPath
  } else if (payload.scope === 'profile') {
    if (!profilePatchPath) {
      throw new Error('Profile patch path is not available in current profileContext')
    }
    targetPath = profilePatchPath
  } else if (payload.scope === 'global') {
    targetPath = globalPatchPath
  }

  // If targetPath is not yet determined, search candidate files in order:
  const candidatePaths: string[] = targetPath
    ? [targetPath]
    : [
        ...(payload.scope === 'project' ? (projectConfigPaths || []) : []),
        ...(payload.scope !== 'global' && payload.scope !== 'project' ? (profilePatchPath ? [profilePatchPath] : []) : []),
        ...(payload.scope !== 'profile' && payload.scope !== 'project'
          ? [globalPatchPath, ...(globalAgentsMcpPath ? [globalAgentsMcpPath] : [])]
          : []),
        ...(payload.scope === undefined
          ? [
              ...(profilePatchPath ? [profilePatchPath] : []),
              globalPatchPath,
              ...(globalAgentsMcpPath ? [globalAgentsMcpPath] : []),
              ...(projectConfigPaths || []),
            ]
          : []),
      ].filter((p): p is string => Boolean(p))

  // Strip possible scope prefix for ID matching
  const rawId = payload.id ? payload.id.replace(/^(project|profile|global):/, '') : ''

  for (const candidatePath of candidatePaths) {
    try {
      if (candidatePath.endsWith('.json')) {
        const ok = await toggleJsonMcp(candidatePath, payload)
        if (ok) return candidatePath
      } else {
        const ok = await toggleYamlMcp(candidatePath, payload, rawId)
        if (ok) return candidatePath
      }
    } catch (err: any) {
      if (err?.code !== 'ENOENT') {
        throw err
      }
    }
  }

  throw new Error(`MCP server not found in allowed patch/config files: ${payload.id || payload.serverName}`)
}

/** Open a target file or folder in the host OS default file manager */
async function openNativeFolder(targetPath: string): Promise<void> {
  let folderToOpen = path.resolve(targetPath)
  try {
    const st = await fs.promises.stat(folderToOpen)
    if (!st.isDirectory()) {
      folderToOpen = path.dirname(folderToOpen)
    }
  } catch {
    folderToOpen = path.dirname(folderToOpen)
  }

  const program = process.platform === 'darwin' ? 'open'
    : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open'
  // Missing launchers report an asynchronous error, not a synchronous throw.
  await new Promise<void>((resolve, reject) => {
    const child = spawn(program, [folderToOpen], { detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

/** Move a skill between skills and skills-disable */
async function toggleSkill(payload: ToggleSkillPayload): Promise<{ newPath: string; enabled: boolean }> {
  const targetDirName = payload.enabled ? 'skills' : 'skills-disable'
  const targetDir = path.join(payload.parentDir, targetDirName)
  await fs.promises.mkdir(targetDir, { recursive: true })
  const targetPath = path.join(targetDir, payload.filename)

  const isLink = (await fs.promises.lstat(payload.path)).isSymbolicLink()
  const link = isLink ? await fs.promises.readlink(payload.path) : undefined
  try {
    // A relative link can resolve differently after moving to another directory.
    if (link !== undefined && !path.isAbsolute(link)) {
      const sourceDir = await fs.promises.realpath(path.dirname(payload.path))
      const destDir = await fs.promises.realpath(targetDir)
      if (path.resolve(sourceDir, link) !== path.resolve(destDir, link)) {
        const relative = path.relative(destDir, path.resolve(sourceDir, link)) || '.'
        await moveLink(relative)
        return { newPath: targetPath, enabled: payload.enabled }
      }
    }
    await fs.promises.rename(payload.path, targetPath)
  } catch (err: any) {
    if (err?.code !== 'EXDEV') throw err
    if (link !== undefined) {
      await moveLink(link)
    } else {
      await fs.promises.cp(payload.path, targetPath, { recursive: true })
      await fs.promises.rm(payload.path, { recursive: true, force: true })
    }
  }

  async function moveLink(target: string) {
    const type = (await fs.promises.stat(payload.path)).isDirectory() ? 'dir' : 'file'
    await fs.promises.symlink(target, targetPath, type)
    await fs.promises.unlink(payload.path)
  }

  return { newPath: targetPath, enabled: payload.enabled }
}

let cachedMcpClientPlugin: any = null

/** Safe resolver for the @deepseek-ai/dsh-mcp-client plugin without uninjected property access */
export async function resolveMcpClientPlugin(ctx: Context): Promise<any> {
  // 1. Try finding from active Cordis registry
  try {
    const registry = (ctx as any).root?.registry || (ctx as any).registry
    if (registry && typeof registry.get === "function") {
      try {
        const found = registry.get("@deepseek-ai/dsh-mcp-client")
        if (typeof found?.apply === 'function' || typeof found === 'function') return found
      } catch {}
    }
    if (registry && typeof registry.values === 'function') {
      for (const runtime of registry.values()) {
        if (
          runtime &&
          (runtime.name === 'mcp-client' ||
            runtime.name === 'dsh-mcp-client' ||
            runtime.name === '@deepseek-ai/dsh-mcp-client')
        ) {
          return {
            name: runtime.name || 'mcp-client',
            apply: runtime.callback,
            Config: runtime.Config,
            inject: ['tools'],
          }
        }
      }
    }
  } catch {}

  if (cachedMcpClientPlugin) return cachedMcpClientPlugin

  // 2. Direct package import
  try {
    const pkg = '@deepseek-ai/dsh-mcp-client';
    const mod = await import(/* @vite-ignore */ pkg)
    if (mod && (typeof mod.apply === 'function' || typeof mod.default === 'function')) {
      cachedMcpClientPlugin = mod.default || mod
      return cachedMcpClientPlugin
    }
  } catch {}

  // 3. Search in global pnpm directories / DSH directories
  try {
    const pnpmGlobal = path.join(os.homedir(), '.local/share/pnpm/global')
    const candidates: string[] = []
    if (fs.existsSync(pnpmGlobal)) {
      const v11 = path.join(pnpmGlobal, 'v11')
      if (fs.existsSync(v11)) {
        for (const sub of fs.readdirSync(v11)) {
          const pnpmDir = path.join(v11, sub, 'node_modules/.pnpm')
          if (fs.existsSync(pnpmDir)) {
            for (const entry of fs.readdirSync(pnpmDir)) {
              if (
                entry.startsWith('@deepseek-ai+dsh-mcp-client@') ||
                entry === '@deepseek-ai+dsh-mcp-client'
              ) {
                const target = path.join(
                  pnpmDir,
                  entry,
                  'node_modules/@deepseek-ai/dsh-mcp-client/lib/index.js',
                )
                if (fs.existsSync(target)) candidates.push(target)
              }
            }
          }
        }
      }
    }

    for (const c of candidates) {
      try {
        const mod = await import(c)
        if (mod && (typeof mod.apply === 'function' || typeof mod.default === 'function')) {
          cachedMcpClientPlugin = mod.default || mod
          return cachedMcpClientPlugin
        }
      } catch {}
    }
  } catch {}

  return null
}

const scopedMcpFibers = new WeakSet<object>()
/** Find and dispose any running global MCP Client fiber in Cordis matching serverName */
export function disposeGlobalMcp(ctx: Context, serverName: string): boolean {
  let disposed = false
  try {
    const registry = (ctx as any).root?.registry || (ctx as any).registry
    if (registry && typeof registry.values === 'function') {
      for (const runtime of registry.values()) {
        if (
          runtime &&
          (runtime.name === 'mcp-client' ||
            runtime.name === 'dsh-mcp-client' ||
            runtime.name === '@deepseek-ai/dsh-mcp-client')
        ) {
          if (runtime.fibers && typeof runtime.fibers[Symbol.iterator] === 'function') {
            for (const fiber of Array.from(runtime.fibers)) {
              const fiberConfig = (fiber as any)?.config
              if (!scopedMcpFibers.has(fiber as object) && fiberConfig?.serverName === serverName) {
                try {
                  if (typeof (fiber as any).dispose === 'function') {
                    ;(fiber as any).dispose()
                    disposed = true
                  }
                } catch (err) {
                  console.warn(`[dsh-mcp-skill-manager] Failed to dispose global fiber for ${serverName}:`, err)
                }
              }
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn(`[dsh-mcp-skill-manager] Failed to search global fibers for ${serverName}:`, err)
  }
  return disposed
}

/** Compute a stable 4-character hex hash from projectRoot for namespace collision avoidance */
export function getProjectHash(projectRoot: string): string {
  return createHash('sha256').update(projectKey(projectRoot)).digest('hex').slice(0, 4)
}

/**
 * Keep existing public tool names under DSH's length limit; scope, not the hash, isolates tools.
 * Example: "kwin-mcp" -> "kwin-mcp-a1b2"
 */
export function toScopedServerName(serverName: string, projectRoot: string): string {
  const hash = getProjectHash(projectRoot)
  const maxBaseLen = 32 - 1 - hash.length // 32 - 1 - 4 = 27
  const base = serverName.slice(0, maxBaseLen)
  return `${base}-${hash}`
}

function projectKey(cwd: string): string {
  const resolved = path.resolve(cwd)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

// Workspace paths are canonical in DSH, while a session header can retain
// the alias it was opened through. Match both sides by the physical root.
async function canonicalProjectRoot(cwd: string): Promise<string> {
  const resolved = path.resolve(cwd)
  return fs.promises.realpath(resolved).catch(() => resolved)
}

interface ProjectAgent {
  ctx: Context
  session: { header: { cwd?: string } }
}

type McpFork = ReturnType<Context['plugin']>

interface ProjectAgentState {
  root: string
  forks: Map<string, McpFork>
  pending: Promise<void>
  closed: boolean
}

/** Mount each connection in the owning Agent's scope, never the Host scope. */
class ProjectMcpRuntime {
  private readonly states = new Map<ProjectAgent, ProjectAgentState>()
  private closed = false

  constructor(
    private readonly ctx: Context,
    private readonly readProject: (root: string) => Promise<McpItem[]>,
  ) {}

  syncAgent(agent: ProjectAgent): Promise<void> {
    const cwd = agent.session?.header?.cwd
    // Project sessions are opened at the project root. Do not infer ownership
    // from process.cwd(), workspace UI selection, or the Agent's mutable cwd.
    if (this.closed || !cwd || !path.isAbsolute(cwd)) return Promise.resolve()
    let state = this.states.get(agent)
    if (!state) {
      state = { root: path.resolve(cwd), forks: new Map(), pending: Promise.resolve(), closed: false }
      this.states.set(agent, state)
    }
    // Read at the head of the queue, so a toggle cannot apply an old snapshot
    // over initialization or over a later toggle.
    const current = state
    current.pending = current.pending.then(async () => {
      if (current.closed) return
      current.root = await canonicalProjectRoot(current.root)
      if (current.closed) return
      const items = await this.readProject(current.root)
      if (current.closed) return
      const enabled = items.filter(item => item.enabled)
      const names = new Set(enabled.map(item => item.serverName))
      for (const [name, fork] of current.forks) {
        if (!names.has(name)) {
          await this.disposeFork(fork)
          current.forks.delete(name)
        }
      }
      await Promise.all(enabled.map(item => this.mount(agent, current, item)))
    }).catch(error => {
      console.warn(`[dsh-mcp-skill-manager] Project MCP sync failed for ${current.root}:`, error)
    })
    return current.pending
  }

  async syncProject(root: string): Promise<void> {
    const key = projectKey(root)
    await Promise.all([...this.states].map(async ([agent, state]) => {
      const agentKey = projectKey(await canonicalProjectRoot(state.root))
      if (agentKey === key && !state.closed) await this.syncAgent(agent)
    }))
  }

  private async mount(agent: ProjectAgent, state: ProjectAgentState, item: McpItem): Promise<void> {
    if (state.closed || state.forks.has(item.serverName)) return
    let fork: McpFork | undefined
    try {
      const client = await resolveMcpClientPlugin(this.ctx)
      if (state.closed) return
      if (!client) throw new Error('DSH MCP client could not be resolved')
      const transport = item.transport === 'stdio'
        ? { transport: 'stdio', command: item.command, args: item.args ?? [], cwd: state.root }
        : { transport: item.transport, url: item.url }
      fork = agent.ctx.plugin(client, {
        ...transport,
        serverName: toScopedServerName(item.serverName, state.root),
        // agent/created is awaited by DSH; a slow server must not block it indefinitely.
        startupTimeoutMs: 5000,
      })
      scopedMcpFibers.add(fork.ctx?.fiber ?? fork)
      state.forks.set(item.serverName, fork)
      await fork
    } catch (error) {
      if (fork) {
        await this.disposeFork(fork)
        if (state.forks.get(item.serverName) === fork) state.forks.delete(item.serverName)
      }
      if (!state.closed) console.warn(`[dsh-mcp-skill-manager] Could not mount ${item.serverName} for ${state.root}:`, error)
    }
  }

  private async disposeFork(fork: McpFork): Promise<void> {
    try {
      await fork.dispose()
    } catch (error) {
      console.warn('[dsh-mcp-skill-manager] Could not dispose project MCP:', error)
    }
  }

  async disposeAgent(agent: ProjectAgent): Promise<void> {
    const state = this.states.get(agent)
    if (!state) return
    this.states.delete(agent)
    state.closed = true
    await Promise.all([...state.forks.values()].map(fork => this.disposeFork(fork)))
    state.forks.clear()
  }

  async dispose(): Promise<void> {
    this.closed = true
    await Promise.all([...this.states.keys()].map(agent => this.disposeAgent(agent)))
  }
}

export async function apply(ctx: Context, config: { codeMode?: boolean } = {}): Promise<void> {
  const connection = ctx.get('connection') as any
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const agentsHome = process.env.DSH_AGENTS_HOME || path.join(os.homedir(), '.agents')
  const readProjectMcps = (root: string) => {
    const { globalPatchPath, globalAgentsMcpPath, profilePatchPath } = getAllowedPatchPaths(ctx, dshHome, root, agentsHome)
    return collectProjectMcps(root, new Set([globalPatchPath, globalAgentsMcpPath, profilePatchPath]
      .filter((value): value is string => value !== undefined)))
  }
  const activeModes = new Map<string, { agent: Agent; modes: AgentModes; root: string }>()
  const settingsFile = (root: string) => root ? path.join(root, '.agents', 'tools.json') : path.join(agentsHome, 'tools.json')
  const globalMcps = async () => {
    const paths = getAllowedPatchPaths(ctx, dshHome, undefined, agentsHome)
    const sources = await Promise.all([
      paths.profilePatchPath ? readMcpsFromFile(paths.profilePatchPath, 'profile') : [],
      readMcpsFromFile(paths.globalPatchPath, 'global'),
      paths.globalAgentsMcpPath ? readMcpsFromJsonFile(paths.globalAgentsMcpPath, 'global') : [],
    ])
    return sources.flat()
  }
  const readPolicy = async (root: string) => {
    const [settings, project, global] = await Promise.all([
      readSettings(settingsFile(root)), root ? readProjectMcps(root) : [], globalMcps(),
    ])
    const prefixes = new Map<string, Exposure>()
    const enabledServerModes = new Set<Exposure>()
    for (const mcp of [...project, ...global]) {
      const publicName = mcp.scope === 'project' ? toScopedServerName(mcp.serverName, root) : mcp.serverName
      const prefix = 'mcp__' + publicName.replace(/[^A-Za-z0-9_-]/g, '_') + '__'
      if (mcp.exposure && !prefixes.has(prefix)) {
        prefixes.set(prefix, mcp.exposure)
        if (mcp.enabled) enabledServerModes.add(mcp.exposure)
      }
    }
    return { settings, enabledServerModes, servers: new Map([...prefixes].sort(([a], [b]) => b.length - a.length)) }
  }
  async function enableModeEntry(root: string, settings: ToolSettings, mode: Exposure) {
    const entry = modeEntry(mode)
    if (!entry) return
    const setting = settings.get(entry)
    if (!setting?.disabled) return
    await updateSetting(settingsFile(root), entry, { disabled: false })
    setting.disabled = false
  }
  async function refreshModes(root: string | undefined, enabledMcp?: { exposure?: Exposure | undefined }) {
    const groups = Map.groupBy(activeModes.values(), entry => entry.root)
    for (const [project, sessions] of groups) {
      if (root !== undefined && project !== root) continue
      const policy = await readPolicy(project)
      if (enabledMcp) {
        for (const { modes } of sessions) {
          await enableModeEntry(project, policy.settings, enabledMcp.exposure ?? modes.defaultExposure())
        }
      }
      for (const { modes } of sessions) modes.update(policy)
    }
  }
  let pending = Promise.resolve()
  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const task = pending.then(operation)
    pending = task.then(() => {}, () => {})
    return task
  }
  if (config.codeMode !== false && typeof ctx.inject === 'function') {
    ctx.inject(['tools', 'systemPrompt', 'ptcRuntime', 'loader', 'agents'], async (scope: Context) => {
      const attach = await loadModeRuntime(scope)
      if (!attach) return
      let closed = false
      const attachAgent = (agent: Agent) => serialize(async () => {
        if (closed || activeModes.has(agent.session.id)) return
        const cwd = agent.session.header.cwd
        const root = cwd && path.isAbsolute(cwd) ? await canonicalProjectRoot(cwd) : ''
        const policy = await readPolicy(root)
        if (closed) return
        const modes = attach(agent, policy)
        if (modes) {
          activeModes.set(agent.session.id, { agent, modes, root })
          const required = new Set(policy.enabledServerModes)
          for (const item of modes.builtins()) {
            if (item.enabled && policy.settings.get(item.id)?.exposure) required.add(item.exposure)
          }
          for (const mode of required) await enableModeEntry(root, policy.settings, mode)
          for (const entry of activeModes.values()) {
            if (entry.root === root) entry.modes.update(policy)
          }
        }
      }).catch(error => console.warn('[dsh-mcp-skill-manager] Tool modes unavailable:', error))
      scope.effect(() => () => {
        closed = true
        for (const { modes } of activeModes.values()) modes.detach()
        activeModes.clear()
      })
      ;(scope as any).on('agent/created', ({ agent }: { agent: Agent }) => attachAgent(agent))
      ;(scope as any).on('agent/disposed', ({ agent }: { agent: Agent }) => serialize(async () => {
        activeModes.get(agent.session.id)?.modes.detach()
        activeModes.delete(agent.session.id)
      }))
      await Promise.all((scope.get('agents')?.list() ?? []).map(attachAgent))
    })
  }
  const mcpRuntime = new ProjectMcpRuntime(ctx, readProjectMcps)
  if (typeof ctx.effect === 'function') ctx.effect(() => () => mcpRuntime.dispose())
  if (typeof ctx.on === 'function') {
    ;(ctx as any).on('agent/created', async ({ agent }: { agent: ProjectAgent }) => {
      await mcpRuntime.syncAgent(agent)
    })
    ;(ctx as any).on('agent/disposed', ({ agent }: { agent: ProjectAgent }) => {
      void mcpRuntime.disposeAgent(agent)
    })
  }

  if (connection && connection.rpc) {
    connection.rpc.handle(
      RPC_CHANNEL,
      async (endpoint: string, payload: any): Promise<RpcResult<any>> => {
        try {
          // Precise Resolution of project root & workspace roots per session
          const workspaceRegistry = ctx.get('workspaceRegistry') as any
          let workspaces: any[] = []
          if (workspaceRegistry && typeof workspaceRegistry.list === 'function') {
            const list = workspaceRegistry.list()
            if (Array.isArray(list)) workspaces = list
          }

          const workspaceRoots = workspaces.map((w: any) => w?.path).filter((p): p is string => Boolean(p))

          let cwd: string | null = null

          // 1. Try finding workspace matching current sessionId
          if (payload?.sessionId && workspaces.length > 0) {
            const ws = workspaces.find((w: any) => Array.isArray(w.sessionIds) && w.sessionIds.includes(payload.sessionId))
            if (ws?.path) cwd = ws.path
          }

          // 2. Try querying global sessions service for session header cwd
          if (!cwd && payload?.sessionId) {
            try {
              const sessionsService = ctx.get('sessions') as any
              if (sessionsService) {
                const s = typeof sessionsService.get === 'function'
                  ? sessionsService.get(payload.sessionId)
                  : (sessionsService.store?.get?.(payload.sessionId) || sessionsService.list?.get?.(payload.sessionId))
                if (s?.header?.cwd) cwd = s.header.cwd
              }
            } catch {}
          }

          // 3. Try matching payload configPath or path to workspaces
          if (!cwd && payload?.configPath && workspaces.length > 0) {
            const resolvedConfig = path.resolve(payload.configPath)
            const matchedWs = workspaces.find((w: any) => w?.path && (resolvedConfig === path.resolve(w.path) || resolvedConfig.startsWith(path.resolve(w.path) + path.sep)))
            if (matchedWs?.path) cwd = matchedWs.path
          }

          if (!cwd && payload?.path && workspaces.length > 0) {
            const resolvedTarget = path.resolve(payload.path)
            const matchedWs = workspaces.find((w: any) => w?.path && (resolvedTarget === path.resolve(w.path) || resolvedTarget.startsWith(path.resolve(w.path) + path.sep)))
            if (matchedWs?.path) cwd = matchedWs.path
          }

          // 4. If payload specifies an explicit path
          if (!cwd && payload?.path) {
            cwd = path.resolve(payload.path)
          }

          // 5. Fallback to process.cwd() or single workspace only if sessionId not provided
          if (!cwd && !payload?.sessionId) {
            if (workspaces.length === 1 && workspaces[0]?.path) {
              cwd = workspaces[0].path
            } else {
              cwd = process.cwd()
            }
          }

          const active = activeModes.get(payload?.sessionId)
          const projectRoot = active?.root || (cwd ? await canonicalProjectRoot(cwd) : null)
          const allowedPaths = getAllowedPatchPaths(ctx, dshHome, projectRoot || undefined, agentsHome, workspaceRoots)

          if (endpoint === 'set-mode' || endpoint === 'toggle-builtin') {
            if (!active) throw new Error('当前会话的工具模式不可用')
            const { kind, id, exposure, enabled } = payload
            if (endpoint === 'set-mode' ? !isExposure(exposure) : typeof enabled !== 'boolean') throw new Error('无效的工具设置')
            await serialize(async () => {
              if (kind === 'builtin') {
                const item = active.modes.builtins().find(item => item.id === id)
                if (!item || (endpoint === 'set-mode' && item.modes && !item.modes.includes(exposure))) throw new Error('该工具不支持此设置')
                const setMode = endpoint === 'set-mode'
                const nextEnabled = setMode ? item.enabled : enabled
                const nextMode = setMode ? exposure : item.exposure
                await updateSetting(settingsFile(active.root), id, setMode ? { exposure } : { disabled: !enabled }, nextEnabled ? nextMode : undefined)
                await refreshModes(active.root)
              } else if (kind === 'mcp' && endpoint === 'set-mode') {
                const items = payload.scope === 'project' && active.root ? await readProjectMcps(active.root) : await globalMcps()
                const target = items.find(m => m.id === id && m.scope === payload.scope && m.configPath === payload.configPath)
                if (!target) throw new Error('当前会话中找不到该 MCP 服务')
                const paths = getAllowedPatchPaths(ctx, dshHome, active.root || undefined, agentsHome)
                await toggleMcp(paths, { ...target, exposure })
                await refreshModes(target.scope === 'project' ? active.root : undefined, target.enabled ? { exposure } : undefined)
              } else throw new Error('不支持的扩展类型')
            })
            return { ok: true, value: {} }
          }

          if (endpoint === 'list') {
            // 1. Project-level skills (only if projectRoot resolved)
            const globalSkillParents = new Set(
              [dshHome, agentsHome].map((parentDir) => skillParentKey(parentDir)),
            )
            let projectSkills: SkillItem[] = []
            let projectMcps: McpItem[] = []

            if (projectRoot) {
              const skillRoot = await findSkillProjectRoot(projectRoot)
              const projectDshParent = path.join(skillRoot, '.dsh')
              const projectAgentsParent = path.join(skillRoot, '.agents')
              const [projectDshSkills, projectAgentsSkills] = await Promise.all([
                globalSkillParents.has(skillParentKey(projectDshParent))
                  ? Promise.resolve([] as SkillItem[])
                  : collectSkillsForParent(projectDshParent, 'project', 'project-dsh'),
                globalSkillParents.has(skillParentKey(projectAgentsParent))
                  ? Promise.resolve([] as SkillItem[])
                  : collectSkillsForParent(projectAgentsParent, 'project', 'project-agents'),
              ])
              projectSkills = sortByEnabled([...projectDshSkills, ...projectAgentsSkills])

              projectMcps = sortByEnabled(await readProjectMcps(projectRoot))
            }

            // 2. Global-level skills
            const [globalDshSkills, globalAgentsSkills] = await Promise.all([
              collectSkillsForParent(dshHome, 'global', 'user-dsh'),
              collectSkillsForParent(agentsHome, 'global', 'user-agents'),
            ])
            const globalSkills = sortByEnabled([...globalDshSkills, ...globalAgentsSkills])

            // 4. Profile & Global MCPs (.dsh/cordis.patch.yml + .agents/mcp.json)
            const [profileMcps, globalPatchMcps, globalAgentsMcps] = await Promise.all([
              allowedPaths.profilePatchPath
                ? readMcpsFromFile(allowedPaths.profilePatchPath, 'profile')
                : Promise.resolve([] as McpItem[]),
              readMcpsFromFile(allowedPaths.globalPatchPath, 'global'),
              allowedPaths.globalAgentsMcpPath
                ? readMcpsFromJsonFile(allowedPaths.globalAgentsMcpPath, 'global')
                : Promise.resolve([] as McpItem[]),
            ])

            // Deduplicate global MCPs by serverName
            const seenGlobalNames = new Set<string>()
            const combinedGlobalMcps: McpItem[] = []
            for (const m of [...profileMcps, ...globalPatchMcps, ...globalAgentsMcps]) {
              if (!seenGlobalNames.has(m.serverName)) {
                seenGlobalNames.add(m.serverName)
                combinedGlobalMcps.push(m)
              }
            }
            const globalMcps = sortByEnabled(combinedGlobalMcps)

            const data: ManagerData = {
              projectRoot,
              modesAvailable: Boolean(active), defaultExposure: active?.modes.defaultExposure() ?? 'direct',
              builtinTools: sortByEnabled(active?.modes.builtins() ?? []),
              projectSkills,
              globalSkills,
              projectMcps,
              globalMcps,
            }

            return { ok: true, value: data }
          }

          if (endpoint === 'toggle-skill') {
            const res = await toggleSkill(payload as ToggleSkillPayload)
            return { ok: true, value: res }
          }

          if (endpoint === 'toggle-mcp') {
            const { id, serverName, enabled, scope, configPath } = payload
            await serialize(async () => {
              const file = await changeMcp(allowedPaths, { id, serverName, enabled, scope, configPath })
              if (!enabled || !activeModes.size) return
              const shared = file === allowedPaths.profilePatchPath || file === allowedPaths.globalPatchPath || file === allowedPaths.globalAgentsMcpPath
              const read = file.endsWith('.json') ? readMcpsFromJsonFile : readMcpsFromFile
              const items = await read(file, shared ? 'global' : 'project')
              const rawId = id?.replace(/^(project|profile|global):/, '')
              const target = items.find(item => item.serverName === serverName || item.id.slice(item.scope.length + 1) === rawId)
              if (target?.enabled) await refreshModes(shared ? undefined : projectRoot ?? '', target)
            })

            const rawId = payload.id ? payload.id.replace(/^(project|profile|global):/, '') : ''
            const targetServerName = payload.serverName || rawId

            // Dynamic Cordis mount/unmount synchronization for project MCPs
            const targetScope = payload.scope || (payload.configPath && allowedPaths.projectConfigPaths?.includes(path.resolve(payload.configPath)) ? 'project' : undefined)
            if (targetScope === 'project' && projectRoot) {
              await mcpRuntime.syncProject(projectRoot)
            } else if (!payload.enabled && targetServerName) {
              // If a Global or Profile MCP is turned off, immediately dispose any running fiber in Cordis
              // so that the background process is terminated and tools are immediately unregistered from ctx.tools!
              disposeGlobalMcp(ctx, targetServerName)
            }

            return { ok: true, value: { enabled: payload.enabled } }
          }

          if (endpoint === 'open-folder') {
            const targetPath = String(payload?.path ?? '')
            if (targetPath) {
              await openNativeFolder(targetPath)
              return { ok: true, value: { opened: true } }
            }
            return {
              ok: false,
              error: { code: 'bad-request', message: 'Path is required', details: {} },
            }
          }

          return {
            ok: false,
            error: { code: 'bad-request', message: `Unknown endpoint: ${endpoint}`, details: {} },
          }
        } catch (err: any) {
          return {
            ok: false,
            error: { code: 'internal', message: String(err?.message ?? err), details: {} },
          }
        }
      },
      { authority: 'loopback' },
    )
  }
  const agents: ProjectAgent[] = ctx.get('agents')?.list() ?? []
  await Promise.all(agents.map(agent => mcpRuntime.syncAgent(agent)))
}
