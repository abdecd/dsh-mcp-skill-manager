import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isExposure, type Exposure } from './shared.ts'

export interface ToolSetting {
  disabled?: boolean
  exposure?: Exposure
}
export type ToolSettings = Map<string, ToolSetting>

async function readDocument(file: string) {
  try {
    const doc = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!doc || typeof doc !== 'object' || Array.isArray(doc) ||
      (doc.tools !== undefined && (!doc.tools || typeof doc.tools !== 'object' || Array.isArray(doc.tools)))) {
      throw new Error('tools.json 配置格式无效')
    }
    return doc
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
}

export async function readSettings(file: string): Promise<ToolSettings> {
  const doc = await readDocument(file)
  const settings: ToolSettings = new Map()
  for (const [name, entry] of Object.entries(doc.tools ?? {})) {
    if (!entry || typeof entry !== 'object') continue
    const setting: ToolSetting = {}
    if ('disabled' in entry && typeof entry.disabled === 'boolean') setting.disabled = entry.disabled
    if ('exposure' in entry && isExposure(entry.exposure)) setting.exposure = entry.exposure
    settings.set(name, setting)
  }
  return settings
}

export function modeEntry(exposure?: Exposure): string | undefined {
  if (exposure === 'deferred') return 'tool_search'
  if (exposure === 'codemode') return 'run_code'
}

export async function updateSetting(file: string, name: string, change: ToolSetting, activateFor?: Exposure): Promise<void> {
  const doc = await readDocument(file)
  const tools = doc.tools ?? {}
  doc.tools = { ...tools, [name]: { ...(Object.hasOwn(tools, name) ? tools[name] : {}), ...change } }
  const entry = modeEntry(activateFor)
  if (entry && doc.tools[entry]?.disabled === true) {
    doc.tools[entry] = { ...doc.tools[entry], disabled: false }
  }
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    await fs.rename(tmp, file)
  } finally {
    await fs.rm(tmp, { force: true })
  }
}
