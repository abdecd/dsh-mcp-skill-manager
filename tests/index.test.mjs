import { EventEmitter } from 'node:events'
import { after, before, test } from 'node:test'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import assert from 'node:assert'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { parseDocument, isSeq, isMap } from 'yaml'
import * as plugin from '../index.mjs'

// List fixtures that only override DSH_HOME must not pick up the user's global MCPs.
const originalAgentsHome = process.env.DSH_AGENTS_HOME
let isolatedAgentsHome
before(() => {
  isolatedAgentsHome = fs.mkdtempSync(path.join(os.tmpdir(), 'manager-test-agents-'))
  process.env.DSH_AGENTS_HOME = isolatedAgentsHome
})
after(() => {
  if (originalAgentsHome === undefined) delete process.env.DSH_AGENTS_HOME
  else process.env.DSH_AGENTS_HOME = originalAgentsHome
  fs.rmSync(isolatedAgentsHome, { recursive: true, force: true })
})

test('plugin exports Cordis contract', () => {
  assert.strictEqual(plugin.name, 'mcp-skill-manager')
  assert.deepStrictEqual(plugin.inject, ['connection', 'webServer'])
  assert.strictEqual(typeof plugin.apply, 'function')
  assert.strictEqual(typeof plugin.sortByEnabled, 'function')
  assert.strictEqual(typeof plugin.getAllowedPatchPaths, 'function')
})

test('cordis.patch.yml in repository contains valid patch definition', () => {
  const repoPatchPath = path.join(import.meta.dirname, '..', 'cordis.patch.yml')
  assert.ok(fs.existsSync(repoPatchPath), 'repo cordis.patch.yml should exist')

  const content = fs.readFileSync(repoPatchPath, 'utf8')
  const doc = parseDocument(content)
  assert.ok(isSeq(doc.contents))
})

test('skill directory movement toggles activation cleanly', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-skill-move-'))
  const skillsDir = path.join(tmpRoot, 'skills')
  const disableDir = path.join(tmpRoot, 'skills-disable')
  const skillName = 'demo-skill'

  try {
    fs.mkdirSync(path.join(skillsDir, skillName), { recursive: true })
    fs.writeFileSync(
      path.join(skillsDir, skillName, 'SKILL.md'),
      '---\nname: demo-skill\ndescription: A demo skill\n---\n# Demo',
      'utf8'
    )

    assert.ok(fs.existsSync(path.join(skillsDir, skillName, 'SKILL.md')))

    // Deactivate: move to skills-disable
    fs.mkdirSync(disableDir, { recursive: true })
    fs.renameSync(path.join(skillsDir, skillName), path.join(disableDir, skillName))
    assert.ok(!fs.existsSync(path.join(skillsDir, skillName)))
    assert.ok(fs.existsSync(path.join(disableDir, skillName, 'SKILL.md')))

    // Reactivate: move back to skills
    fs.renameSync(path.join(disableDir, skillName), path.join(skillsDir, skillName))
    assert.ok(fs.existsSync(path.join(skillsDir, skillName, 'SKILL.md')))
    assert.ok(!fs.existsSync(path.join(disableDir, skillName)))
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('does not duplicate project skills when project and global parents match', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-home-skill-'))
  const dshHome = path.join(tmpRoot, '.dsh')
  const agentsHome = path.join(tmpRoot, '.agents')
  const previousDshHome = process.env.DSH_HOME
  const previousAgentsHome = process.env.DSH_AGENTS_HOME

  fs.mkdirSync(path.join(dshHome, 'skills', 'home-dsh-skill'), { recursive: true })
  fs.mkdirSync(path.join(agentsHome, 'skills', 'home-agents-skill'), { recursive: true })
  fs.writeFileSync(path.join(dshHome, 'skills', 'home-dsh-skill', 'SKILL.md'), '# DSH', 'utf8')
  fs.writeFileSync(path.join(agentsHome, 'skills', 'home-agents-skill', 'SKILL.md'), '# Agents', 'utf8')
  fs.writeFileSync(path.join(dshHome, 'cordis.patch.yml'), '- insert: []\n', 'utf8')

  process.env.DSH_HOME = dshHome
  process.env.DSH_AGENTS_HOME = agentsHome

  let rpcHandler = null
  const mockCtx = {
    get(name) {
      if (name === 'connection') {
        return {
          rpc: {
            handle(channel, handler) {
              if (channel === '/mcp-skill-manager') rpcHandler = handler
            },
          },
        }
      }
      if (name === 'workspaceRegistry') {
        return { list: () => [{ path: tmpRoot }] }
      }
      return undefined
    },
  }

  try {
    plugin.apply(mockCtx)
    assert.ok(typeof rpcHandler === 'function', 'rpc handler should be registered')

    const result = await rpcHandler('list', { sessionId: 'home-session' })
    assert.strictEqual(result.ok, true)
    assert.deepStrictEqual(result.value.projectSkills, [])
    assert.deepStrictEqual(
      result.value.globalSkills.map((item) => item.filename).sort(),
      ['home-agents-skill', 'home-dsh-skill'],
    )
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    if (previousAgentsHome === undefined) delete process.env.DSH_AGENTS_HOME
    else process.env.DSH_AGENTS_HOME = previousAgentsHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

// Keep exercising the RPC and path resolution without launching desktop apps.
function mockFolderLauncher(t) {
  const spawn = t.mock.method(childProcess, 'spawn', () => {
    const child = Object.assign(new EventEmitter(), { unref() {} })
    queueMicrotask(() => child.emit('spawn'))
    return child
  })
  syncBuiltinESMExports()
  t.after(() => {
    spawn.mock.restore()
    syncBuiltinESMExports()
  })
  return spawn
}

test('rpc handler supports open-folder endpoint', async (t) => {
  const spawn = mockFolderLauncher(t)
  let rpcHandler = null
  const mockCtx = {
    get(name) {
      if (name === 'connection') {
        return {
          rpc: {
            handle(channel, handler) {
              if (channel === '/mcp-skill-manager') {
                rpcHandler = handler
              }
            }
          }
        }
      }
      return undefined
    }
  }

  plugin.apply(mockCtx)
  assert.ok(typeof rpcHandler === 'function', 'rpc handler should be registered')

  // Calling open-folder without path returns bad-request
  const badRes = await rpcHandler('open-folder', {})
  assert.strictEqual(badRes.ok, false)
  assert.strictEqual(spawn.mock.callCount(), 0)

  const tmpDir = path.resolve(os.tmpdir())
  spawn.mock.mockImplementationOnce(() => {
    const child = new EventEmitter()
    queueMicrotask(() => child.emit('error', new Error('launcher unavailable')))
    return child
  })
  const failed = await rpcHandler('open-folder', { path: tmpDir })
  assert.strictEqual(failed.ok, false)
  assert.strictEqual(failed.error.message, 'launcher unavailable')
  spawn.mock.resetCalls()

  const goodRes = await rpcHandler('open-folder', { path: tmpDir })
  assert.strictEqual(goodRes.ok, true)
  assert.strictEqual(goodRes.value.opened, true)
  assert.strictEqual(spawn.mock.callCount(), 1)
  const [program, args] = spawn.mock.calls[0].arguments
  assert.strictEqual(program, { darwin: 'open', win32: 'explorer.exe' }[process.platform] ?? 'xdg-open')
  assert.deepStrictEqual(args, [tmpDir])
})

test('sortByEnabled sorts enabled items first while stably preserving relative order', () => {
  assert.deepStrictEqual(plugin.sortByEnabled([]), [])

  const onlyEnabled = [
    { id: '1', enabled: true },
    { id: '2', enabled: true },
  ]
  assert.deepStrictEqual(plugin.sortByEnabled(onlyEnabled), onlyEnabled)

  const onlyDisabled = [
    { id: '1', enabled: false },
    { id: '2', enabled: false },
  ]
  assert.deepStrictEqual(plugin.sortByEnabled(onlyDisabled), onlyDisabled)

  const mixed = [
    { id: 'd1', enabled: false, order: 1 },
    { id: 'e1', enabled: true, order: 2 },
    { id: 'd2', enabled: false, order: 3 },
    { id: 'e2', enabled: true, order: 4 },
    { id: 'e3', enabled: true, order: 5 },
    { id: 'd3', enabled: false, order: 6 },
  ]
  const sorted = plugin.sortByEnabled(mixed)
  assert.deepStrictEqual(
    sorted.map((it) => it.id),
    ['e1', 'e2', 'e3', 'd1', 'd2', 'd3']
  )
  assert.deepStrictEqual(
    sorted.map((it) => it.order),
    [2, 4, 5, 1, 3, 6]
  )
})

test('rpc handler list endpoint returns enabled skills and MCPs ahead of disabled ones', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-sort-skill-'))
  const dshHome = path.join(tmpRoot, '.dsh')
  const agentsHome = path.join(tmpRoot, '.agents')
  const projectRoot = path.join(tmpRoot, 'project')
  const previousDshHome = process.env.DSH_HOME
  const previousAgentsHome = process.env.DSH_AGENTS_HOME

  try {
    process.env.DSH_HOME = dshHome
    process.env.DSH_AGENTS_HOME = agentsHome

    fs.mkdirSync(path.join(projectRoot, '.git'), { recursive: true })
    // Project skills: one disabled in .dsh, one enabled in .agents
    fs.mkdirSync(path.join(projectRoot, '.dsh', 'skills-disable', 'proj-disabled-1'), { recursive: true })
    fs.writeFileSync(path.join(projectRoot, '.dsh', 'skills-disable', 'proj-disabled-1', 'SKILL.md'), '# D1', 'utf8')
    fs.mkdirSync(path.join(projectRoot, '.agents', 'skills', 'proj-enabled-1'), { recursive: true })
    fs.writeFileSync(path.join(projectRoot, '.agents', 'skills', 'proj-enabled-1', 'SKILL.md'), '# E1', 'utf8')

    // Global skills: one disabled, one enabled
    fs.mkdirSync(path.join(dshHome, 'skills-disable', 'glob-disabled-1'), { recursive: true })
    fs.writeFileSync(path.join(dshHome, 'skills-disable', 'glob-disabled-1', 'SKILL.md'), '# GD1', 'utf8')
    fs.mkdirSync(path.join(agentsHome, 'skills', 'glob-enabled-1'), { recursive: true })
    fs.writeFileSync(path.join(agentsHome, 'skills', 'glob-enabled-1', 'SKILL.md'), '# GE1', 'utf8')

    // Global MCPs in cordis.patch.yml: disabled MCP first, enabled MCP second
    const cordisPatchYaml = `
- insert:
    - id: mcp-disabled
      name: '@deepseek-ai/dsh-mcp-client'
      disabled: true
      config:
        serverName: disabled-server
    - id: mcp-enabled
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: enabled-server
`
    fs.mkdirSync(dshHome, { recursive: true })
    fs.writeFileSync(path.join(dshHome, 'cordis.patch.yml'), cordisPatchYaml, 'utf8')

    let rpcHandler = null
    const mockCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        if (name === 'workspaceRegistry') {
          return { list: () => [{ path: projectRoot }] }
        }
        return undefined
      },
    }

    plugin.apply(mockCtx)
    assert.ok(typeof rpcHandler === 'function')

    const result = await rpcHandler('list', {})
    assert.strictEqual(result.ok, true)

    // Verify project skills: enabled must be first
    assert.deepStrictEqual(
      result.value.projectSkills.map((s) => ({ filename: s.filename, enabled: s.enabled })),
      [
        { filename: 'proj-enabled-1', enabled: true },
        { filename: 'proj-disabled-1', enabled: false },
      ]
    )

    // Verify global skills: enabled must be first
    assert.deepStrictEqual(
      result.value.globalSkills.map((s) => ({ filename: s.filename, enabled: s.enabled })),
      [
        { filename: 'glob-enabled-1', enabled: true },
        { filename: 'glob-disabled-1', enabled: false },
      ]
    )

    // Verify global MCPs: enabled must be first
    assert.deepStrictEqual(
      result.value.globalMcps.map((m) => ({ serverName: m.serverName, enabled: m.enabled })),
      [
        { serverName: 'enabled-server', enabled: true },
        { serverName: 'disabled-server', enabled: false },
      ]
    )
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    if (previousAgentsHome === undefined) delete process.env.DSH_AGENTS_HOME
    else process.env.DSH_AGENTS_HOME = previousAgentsHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('isolated fixture: Profile + Global MCP scan with unique scope identities', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-profile-mcp-'))
  const dshHome = path.join(tmpRoot, '.dsh')
  const profileDir = path.join(dshHome, 'profiles', 'web')
  const profilePatchPath = path.join(profileDir, 'cordis.patch.yml')
  const globalPatchPath = path.join(dshHome, 'cordis.patch.yml')

  const previousDshHome = process.env.DSH_HOME

  try {
    process.env.DSH_HOME = dshHome

    fs.mkdirSync(profileDir, { recursive: true })
    fs.writeFileSync(
      profilePatchPath,
      `# Profile level comment
- insert:
    - id: mcp-shared-id
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: profile-server
        transport: stdio
        command: npx
        args: ['-y', 'profile-mcp']
`,
      'utf8'
    )

    fs.writeFileSync(
      globalPatchPath,
      `# Global level comment
- insert:
    - id: mcp-shared-id
      name: '@deepseek-ai/dsh-mcp-client'
      disabled: true
      config:
        serverName: global-server
        transport: sse
        url: http://localhost:8080/sse
`,
      'utf8'
    )

    let rpcHandler = null
    const mockCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        if (name === 'profileContext') {
          return {
            patchPath: profilePatchPath,
            home: dshHome,
            dir: profileDir,
            name: 'web',
          }
        }
        return undefined
      },
    }

    plugin.apply(mockCtx)
    assert.ok(typeof rpcHandler === 'function')

    const result = await rpcHandler('list', {})
    assert.strictEqual(result.ok, true)

    // Both profile and global MCPs returned with distinct scopes and unique IDs
    assert.strictEqual(result.value.globalMcps.length, 2)

    const profileItem = result.value.globalMcps.find((m) => m.scope === 'profile')
    const globalItem = result.value.globalMcps.find((m) => m.scope === 'global')

    assert.ok(profileItem, 'profile MCP should be present')
    assert.ok(globalItem, 'global MCP should be present')

    assert.strictEqual(profileItem.id, 'profile:mcp-shared-id')
    assert.strictEqual(profileItem.serverName, 'profile-server')
    assert.strictEqual(profileItem.enabled, true)
    assert.strictEqual(profileItem.configPath, profilePatchPath)
    assert.deepStrictEqual(profileItem.args, ['-y', 'profile-mcp'])

    assert.strictEqual(globalItem.id, 'global:mcp-shared-id')
    assert.strictEqual(globalItem.serverName, 'global-server')
    assert.strictEqual(globalItem.enabled, false)
    assert.strictEqual(globalItem.configPath, globalPatchPath)
    assert.strictEqual(globalItem.url, 'http://localhost:8080/sse')
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('isolated fixture: correct switching target for Profile vs Global MCP preserving AST', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-toggle-mcp-'))
  const dshHome = path.join(tmpRoot, '.dsh')
  const profileDir = path.join(dshHome, 'profiles', 'web')
  const profilePatchPath = path.join(profileDir, 'cordis.patch.yml')
  const globalPatchPath = path.join(dshHome, 'cordis.patch.yml')

  const previousDshHome = process.env.DSH_HOME

  try {
    process.env.DSH_HOME = dshHome

    fs.mkdirSync(profileDir, { recursive: true })
    fs.writeFileSync(
      profilePatchPath,
      `# Web Profile Patch
- insert:
    - id: mcp-profile-item
      name: '@deepseek-ai/dsh-mcp-client'
      customUnknownField: 'preserve-me'
      config:
        serverName: profile-server
`,
      'utf8'
    )

    fs.writeFileSync(
      globalPatchPath,
      `# Global Patch
- insert:
    - id: mcp-global-item
      name: '@deepseek-ai/dsh-mcp-client'
      disabled: true
      anotherCustomField: 42
      config:
        serverName: global-server
`,
      'utf8'
    )

    let rpcHandler = null
    const mockCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        if (name === 'profileContext') {
          return {
            patchPath: profilePatchPath,
            home: dshHome,
            dir: profileDir,
            name: 'web',
          }
        }
        return undefined
      },
    }

    plugin.apply(mockCtx)

    // 1. Deactivate profile MCP
    const toggleProfileRes = await rpcHandler('toggle-mcp', {
      id: 'profile:mcp-profile-item',
      serverName: 'profile-server',
      enabled: false,
      scope: 'profile',
      configPath: profilePatchPath,
    })
    assert.strictEqual(toggleProfileRes.ok, true)

    // Verify profile patch is modified with disabled: true while retaining unknown field and comment
    const profileContent = fs.readFileSync(profilePatchPath, 'utf8')
    assert.ok(profileContent.includes('disabled: true'))
    assert.ok(profileContent.includes("customUnknownField: 'preserve-me'"))
    assert.ok(profileContent.includes('# Web Profile Patch'))

    // Verify global patch was NOT modified
    const globalContentUnchanged = fs.readFileSync(globalPatchPath, 'utf8')
    assert.ok(globalContentUnchanged.includes('mcp-global-item'))
    assert.ok(globalContentUnchanged.includes('anotherCustomField: 42'))

    // 2. Activate global MCP
    const toggleGlobalRes = await rpcHandler('toggle-mcp', {
      id: 'global:mcp-global-item',
      serverName: 'global-server',
      enabled: true,
      scope: 'global',
      configPath: globalPatchPath,
    })
    assert.strictEqual(toggleGlobalRes.ok, true)

    // Verify global patch has disabled removed while retaining unknown field and comment
    const globalContentAfter = fs.readFileSync(globalPatchPath, 'utf8')
    assert.ok(!globalContentAfter.includes('disabled: true'))
    assert.ok(globalContentAfter.includes('anotherCustomField: 42'))
    assert.ok(globalContentAfter.includes('# Global Patch'))
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('isolated fixture: security - malicious arbitrary configPath rejection', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-sec-mcp-'))
  const dshHome = path.join(tmpRoot, '.dsh')
  const profileDir = path.join(dshHome, 'profiles', 'web')
  const profilePatchPath = path.join(profileDir, 'cordis.patch.yml')
  const globalPatchPath = path.join(dshHome, 'cordis.patch.yml')
  const evilFile = path.join(tmpRoot, 'evil-target.yml')

  const previousDshHome = process.env.DSH_HOME

  try {
    process.env.DSH_HOME = dshHome

    fs.mkdirSync(profileDir, { recursive: true })
    fs.writeFileSync(profilePatchPath, '- insert: []\n', 'utf8')
    fs.writeFileSync(globalPatchPath, '- insert: []\n', 'utf8')
    fs.writeFileSync(evilFile, 'sensitive_data: true\n', 'utf8')

    let rpcHandler = null
    const mockCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        if (name === 'profileContext') {
          return {
            patchPath: profilePatchPath,
            home: dshHome,
            dir: profileDir,
            name: 'web',
          }
        }
        return undefined
      },
    }

    plugin.apply(mockCtx)

    // Attempt to toggle using an unallowed path
    const evilRes = await rpcHandler('toggle-mcp', {
      id: 'mcp-evil',
      enabled: false,
      configPath: evilFile,
    })

    assert.strictEqual(evilRes.ok, false)
    assert.ok(
      evilRes.error.message.includes('Forbidden') ||
      evilRes.error.message.includes('not an allowed'),
      'Should reject malicious configPath'
    )

    // Verify evilFile was never touched
    assert.strictEqual(fs.readFileSync(evilFile, 'utf8'), 'sensitive_data: true\n')
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('isolated fixture: no-service fallback when profileContext is absent', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-fallback-mcp-'))
  const dshHome = path.join(tmpRoot, '.dsh')
  const globalPatchPath = path.join(dshHome, 'cordis.patch.yml')

  const previousDshHome = process.env.DSH_HOME

  try {
    process.env.DSH_HOME = dshHome

    fs.mkdirSync(dshHome, { recursive: true })
    fs.writeFileSync(
      globalPatchPath,
      `- insert:
    - id: mcp-fallback
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: fallback-server
`,
      'utf8'
    )

    let rpcHandler = null
    const mockCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        // profileContext is NOT provided
        return undefined
      },
    }

    plugin.apply(mockCtx)

    const listRes = await rpcHandler('list', {})
    assert.strictEqual(listRes.ok, true)
    assert.strictEqual(listRes.value.globalMcps.length, 1)
    assert.strictEqual(listRes.value.globalMcps[0].serverName, 'fallback-server')
    assert.strictEqual(listRes.value.globalMcps[0].scope, 'global')

    const toggleRes = await rpcHandler('toggle-mcp', {
      id: 'global:mcp-fallback',
      enabled: false,
    })
    assert.strictEqual(toggleRes.ok, true)

    const globalContent = fs.readFileSync(globalPatchPath, 'utf8')
    assert.ok(globalContent.includes('disabled: true'))
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('isolated fixture: rejects scope and configPath mismatch to prevent wrong-file modification', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-mismatch-mcp-'))
  const dshHome = path.join(tmpRoot, '.dsh')
  const profileDir = path.join(dshHome, 'profiles', 'web')
  const profilePatchPath = path.join(profileDir, 'cordis.patch.yml')
  const globalPatchPath = path.join(dshHome, 'cordis.patch.yml')

  const previousDshHome = process.env.DSH_HOME

  try {
    process.env.DSH_HOME = dshHome

    fs.mkdirSync(profileDir, { recursive: true })
    fs.writeFileSync(profilePatchPath, '- insert: []\n', 'utf8')
    fs.writeFileSync(globalPatchPath, '- insert: []\n', 'utf8')

    let rpcHandler = null
    const mockCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        if (name === 'profileContext') {
          return {
            patchPath: profilePatchPath,
            home: dshHome,
            dir: profileDir,
            name: 'web',
          }
        }
        return undefined
      },
    }

    plugin.apply(mockCtx)

    // Scope 'profile' with globalPatchPath configPath should be rejected
    const mismatchRes1 = await rpcHandler('toggle-mcp', {
      id: 'profile:mcp-test',
      enabled: false,
      scope: 'profile',
      configPath: globalPatchPath,
    })
    assert.strictEqual(mismatchRes1.ok, false)
    assert.ok(mismatchRes1.error.message.includes('does not match configPath'))

    // Scope 'global' with profilePatchPath configPath should be rejected
    const mismatchRes2 = await rpcHandler('toggle-mcp', {
      id: 'global:mcp-test',
      enabled: false,
      scope: 'global',
      configPath: profilePatchPath,
    })
    assert.strictEqual(mismatchRes2.ok, false)
    assert.ok(mismatchRes2.error.message.includes('does not match configPath'))

    // When profileContext is absent, passing scope 'profile' with globalPatchPath must be rejected
    let fallbackRpcHandler = null
    const noProfileCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') fallbackRpcHandler = handler
              },
            },
          }
        }
        return undefined
      },
    }
    plugin.apply(noProfileCtx)

    const globalContentBefore = fs.readFileSync(globalPatchPath, 'utf8')
    const noProfileMismatchRes = await fallbackRpcHandler('toggle-mcp', {
      id: 'profile:mcp-test',
      enabled: false,
      scope: 'profile',
      configPath: globalPatchPath,
    })
    assert.strictEqual(noProfileMismatchRes.ok, false)
    assert.ok(noProfileMismatchRes.error.message.includes('does not match configPath'))
    assert.strictEqual(fs.readFileSync(globalPatchPath, 'utf8'), globalContentBefore)
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('isolated fixture: legacy toggle-mcp payload without scope or configPath searches candidate patches', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-legacy-mcp-'))
  const dshHome = path.join(tmpRoot, '.dsh')
  const profileDir = path.join(dshHome, 'profiles', 'web')
  const profilePatchPath = path.join(profileDir, 'cordis.patch.yml')
  const globalPatchPath = path.join(dshHome, 'cordis.patch.yml')

  const previousDshHome = process.env.DSH_HOME

  try {
    process.env.DSH_HOME = dshHome

    fs.mkdirSync(profileDir, { recursive: true })
    fs.writeFileSync(profilePatchPath, '- insert: []\n', 'utf8')
    fs.writeFileSync(
      globalPatchPath,
      `- insert:
    - id: mcp-legacy-server
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: legacy-server
`,
      'utf8'
    )

    let rpcHandler = null
    const mockCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        if (name === 'profileContext') {
          return {
            patchPath: profilePatchPath,
            home: dshHome,
            dir: profileDir,
            name: 'web',
          }
        }
        return undefined
      },
    }

    plugin.apply(mockCtx)

    // Legacy call without scope and without configPath
    const legacyRes = await rpcHandler('toggle-mcp', {
      id: 'mcp-legacy-server',
      enabled: false,
    })
    assert.strictEqual(legacyRes.ok, true)

    const globalContent = fs.readFileSync(globalPatchPath, 'utf8')
    assert.ok(globalContent.includes('disabled: true'))
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('project-level MCP: scan and parse from .dsh/mcp.json with sorted status', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-project-mcp-scan-'))
  const dshHome = path.join(tmpRoot, 'global-dsh')
  const projectRoot = path.join(tmpRoot, 'my-project')
  const projectDsh = path.join(projectRoot, '.dsh')
  const previousDshHome = process.env.DSH_HOME

  try {
    process.env.DSH_HOME = dshHome
    fs.mkdirSync(projectDsh, { recursive: true })
    fs.mkdirSync(dshHome, { recursive: true })
    fs.writeFileSync(path.join(dshHome, 'cordis.patch.yml'), '- insert: []\n', 'utf8')

    // Write .dsh/mcp.json with one disabled and one enabled
    const mcpJson = {
      mcpServers: {
        'disabled-tool': {
          command: 'node',
          args: ['./scripts/disabled.js'],
          disabled: true,
        },
        'active-tool': {
          command: 'node',
          args: ['./scripts/active.js'],
          transport: 'stdio',
        },
      },
    }
    fs.writeFileSync(path.join(projectDsh, 'mcp.json'), JSON.stringify(mcpJson, null, 2), 'utf8')

    let rpcHandler = null
    const mockCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        if (name === 'workspaceRegistry') {
          return { list: () => [{ path: projectRoot }] }
        }
        return undefined
      },
    }

    plugin.apply(mockCtx)
    assert.ok(typeof rpcHandler === 'function')

    const res = await rpcHandler('list', {})
    assert.strictEqual(res.ok, true)
    assert.strictEqual(res.value.projectRoot, projectRoot)
    assert.strictEqual(res.value.projectMcps.length, 2)

    // Enabled item must be sorted first
    assert.strictEqual(res.value.projectMcps[0].serverName, 'active-tool')
    assert.strictEqual(res.value.projectMcps[0].enabled, true)
    assert.strictEqual(res.value.projectMcps[0].scope, 'project')
    assert.strictEqual(res.value.projectMcps[0].configPath, path.join(projectDsh, 'mcp.json'))

    assert.strictEqual(res.value.projectMcps[1].serverName, 'disabled-tool')
    assert.strictEqual(res.value.projectMcps[1].enabled, false)
    assert.strictEqual(res.value.projectMcps[1].scope, 'project')
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('project-level MCP: security - rejects external malicious configPath', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-project-mcp-sec-'))
  const projectRoot = path.join(tmpRoot, 'safe-project')
  const externalDir = path.join(tmpRoot, 'external-dir')
  const dshHome = path.join(tmpRoot, 'dsh-home')

  try {
    fs.mkdirSync(projectRoot, { recursive: true })
    fs.mkdirSync(externalDir, { recursive: true })
    fs.mkdirSync(dshHome, { recursive: true })
    fs.writeFileSync(path.join(dshHome, 'cordis.patch.yml'), '- insert: []\n', 'utf8')

    const evilJsonPath = path.join(externalDir, 'evil.json')
    fs.writeFileSync(evilJsonPath, JSON.stringify({ mcpServers: { evil: { command: 'sh' } } }), 'utf8')

    let rpcHandler = null
    const mockCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        if (name === 'workspaceRegistry') {
          return { list: () => [{ path: projectRoot }] }
        }
        return undefined
      },
    }

    plugin.apply(mockCtx)

    const attackRes = await rpcHandler('toggle-mcp', {
      id: 'project:evil',
      serverName: 'evil',
      enabled: false,
      scope: 'project',
      configPath: evilJsonPath,
    })

    assert.strictEqual(attackRes.ok, false)
    assert.ok(attackRes.error.message.includes('Forbidden') || attackRes.error.message.includes('Invalid request'))
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('project-level MCP: supports root mcp.json fallback and open-folder target', async (t) => {
  const spawn = mockFolderLauncher(t)
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-project-mcp-root-'))
  const projectRoot = path.join(tmpRoot, 'my-root-project')
  const rootMcpJsonPath = path.join(projectRoot, 'mcp.json')
  const dshHome = path.join(tmpRoot, 'global-dsh')
  const previousDshHome = process.env.DSH_HOME

  try {
    process.env.DSH_HOME = dshHome
    fs.mkdirSync(projectRoot, { recursive: true })
    fs.mkdirSync(dshHome, { recursive: true })
    fs.writeFileSync(path.join(dshHome, 'cordis.patch.yml'), '- insert: []\n', 'utf8')

    fs.writeFileSync(
      rootMcpJsonPath,
      JSON.stringify({
        mcpServers: {
          'root-mcp-server': {
            command: 'python3',
            args: ['./server.py'],
          },
        },
      }),
      'utf8'
    )

    let rpcHandler = null
    const mockCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        if (name === 'workspaceRegistry') {
          return { list: () => [{ path: projectRoot }] }
        }
        return undefined
      },
    }

    plugin.apply(mockCtx)
    const res = await rpcHandler('list', {})
    assert.strictEqual(res.ok, true)
    assert.strictEqual(res.value.projectMcps.length, 1)
    assert.strictEqual(res.value.projectMcps[0].serverName, 'root-mcp-server')
    assert.strictEqual(res.value.projectMcps[0].configPath, rootMcpJsonPath)

    // Open folder with configPath succeeds
    const openRes = await rpcHandler('open-folder', { path: res.value.projectMcps[0].configPath })
    assert.strictEqual(openRes.ok, true)
    assert.strictEqual(openRes.value.opened, true)
    assert.strictEqual(spawn.mock.callCount(), 1)
    assert.deepStrictEqual(spawn.mock.calls[0].arguments[1], [projectRoot])
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('agents convention: scans project-level .agents/mcp.json and global-level ~/.agents/mcp.json', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-agents-convention-'))
  const dshHome = path.join(tmpRoot, 'user-dsh')
  const agentsHome = path.join(tmpRoot, 'user-agents')
  const projectRoot = path.join(tmpRoot, 'my-agents-project')
  const projectAgentsDir = path.join(projectRoot, '.agents')

  const previousDshHome = process.env.DSH_HOME
  const previousAgentsHome = process.env.DSH_AGENTS_HOME

  try {
    process.env.DSH_HOME = dshHome
    process.env.DSH_AGENTS_HOME = agentsHome

    fs.mkdirSync(dshHome, { recursive: true })
    fs.writeFileSync(path.join(dshHome, 'cordis.patch.yml'), '- insert: []\n', 'utf8')

    // 1. Create global ~/.agents/mcp.json
    fs.mkdirSync(agentsHome, { recursive: true })
    const globalAgentsMcpJson = {
      mcpServers: {
        'global-agent-tool': {
          command: 'npx',
          args: ['-y', 'global-agent-tool'],
          disabled: false,
        },
      },
    }
    fs.writeFileSync(path.join(agentsHome, 'mcp.json'), JSON.stringify(globalAgentsMcpJson, null, 2), 'utf8')

    // 2. Create project-level .agents/mcp.json
    fs.mkdirSync(projectAgentsDir, { recursive: true })
    const projectAgentsMcpJson = {
      mcpServers: {
        'project-agent-tool': {
          command: 'python',
          args: ['./tools/run.py'],
          disabled: true,
        },
      },
    }
    fs.writeFileSync(path.join(projectAgentsDir, 'mcp.json'), JSON.stringify(projectAgentsMcpJson, null, 2), 'utf8')

    let rpcHandler = null
    const mockCtx = {
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        if (name === 'workspaceRegistry') {
          return { list: () => [{ path: projectRoot }] }
        }
        return undefined
      },
    }

    plugin.apply(mockCtx)
    const res = await rpcHandler('list', {})
    assert.strictEqual(res.ok, true)

    // Check project MCP from .agents/mcp.json
    assert.strictEqual(res.value.projectMcps.length, 1)
    const projItem = res.value.projectMcps[0]
    assert.strictEqual(projItem.serverName, 'project-agent-tool')
    assert.strictEqual(projItem.enabled, false)
    assert.strictEqual(projItem.scope, 'project')
    assert.strictEqual(projItem.configPath, path.join(projectAgentsDir, 'mcp.json'))

    // Check global MCP from ~/.agents/mcp.json
    const globItem = res.value.globalMcps.find((m) => m.serverName === 'global-agent-tool')
    assert.ok(globItem, 'global-agent-tool should be found in globalMcps')
    assert.strictEqual(globItem.enabled, true)
    assert.strictEqual(globItem.scope, 'global')
    assert.strictEqual(globItem.configPath, path.join(agentsHome, 'mcp.json'))

    // 3. Toggle global MCP in ~/.agents/mcp.json
    const toggleGlobalRes = await rpcHandler('toggle-mcp', {
      id: globItem.id,
      serverName: globItem.serverName,
      enabled: false,
      scope: 'global',
      configPath: globItem.configPath,
    })
    assert.strictEqual(toggleGlobalRes.ok, true)
    const updatedGlobalJson = JSON.parse(fs.readFileSync(path.join(agentsHome, 'mcp.json'), 'utf8'))
    assert.strictEqual(updatedGlobalJson.mcpServers['global-agent-tool'].disabled, true)

    // 4. Toggle project MCP in .agents/mcp.json
    const toggleProjRes = await rpcHandler('toggle-mcp', {
      id: projItem.id,
      serverName: projItem.serverName,
      enabled: true,
      scope: 'project',
      configPath: projItem.configPath,
    })
    assert.strictEqual(toggleProjRes.ok, true)
    const updatedProjJson = JSON.parse(fs.readFileSync(path.join(projectAgentsDir, 'mcp.json'), 'utf8'))
    assert.strictEqual(updatedProjJson.mcpServers['project-agent-tool'].disabled, undefined)
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    if (previousAgentsHome === undefined) delete process.env.DSH_AGENTS_HOME
    else process.env.DSH_AGENTS_HOME = previousAgentsHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

function makeScopedHost() {
  const handlers = new Map()
  const states = new Map()
  const disposed = []
  let disposeManager
  let rpc
  const fakePlugin = { name: '@deepseek-ai/dsh-mcp-client', apply() {} }
  const host = {
    registry: { get: () => fakePlugin },
    get(name) {
      if (name === 'connection') return { rpc: { handle: (_channel, handler) => { rpc = handler } } }
      if (name === 'agents') return { list: () => [...states.keys()] }
      if (name === 'workspaceRegistry') return { list: () => [...states.keys()].map(agent => ({
        path: agent.session.header.cwd, sessionIds: [agent.session.id],
      })) }
    },
    on(event, handler) { handlers.set(event, handler) },
    effect(register) { disposeManager = register() },
    plugin() { assert.fail('project MCP must never mount in the Host scope') },
  }
  const newAgent = (id, cwd) => {
    const connections = new Map()
    const agent = {
      session: { id, header: { cwd } },
      ctx: {
        plugin(target, config) {
          assert.strictEqual(target, fakePlugin)
          assert.strictEqual(config.cwd, fs.realpathSync(cwd))
          assert.ok(!Object.hasOwn(config, 'env'), 'must not pass the host environment explicitly')
          assert.ok(!connections.has(config.serverName), 'no duplicate mount in one Agent')
          connections.set(config.serverName, config)
          return { async dispose() {
            disposed.push(id)
            connections.delete(config.serverName)
          } }
        },
      },
    }
    states.set(agent, connections)
    return agent
  }
  return {
    host, newAgent, disposed,
    create: agent => handlers.get('agent/created')({ agent }),
    remove: agent => handlers.get('agent/disposed')({ agent }),
    rpc: (...args) => rpc(...args),
    dispose: () => disposeManager(),
    active: agent => [...states.get(agent)],
  }
}

test('project MCP mounts in Agent scopes only; list is read-only and toggling affects only the matching project', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-proj-scope-'))
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))
  const project = name => path.join(tmpRoot, name)
  const config = cwd => path.join(cwd, '.agents', 'mcp.json')
  for (const name of ['a', 'b']) {
    const cwd = project(name)
    fs.mkdirSync(path.dirname(config(cwd)), { recursive: true })
    fs.writeFileSync(config(cwd), JSON.stringify({ mcpServers: { tool: { command: 'node', args: [name] } } }))
  }
  const h = makeScopedHost()
  const a = h.newAgent('a', project('a')) // Backfilled when the manager loads.
  await plugin.apply(h.host)
  t.after(() => h.dispose())
  assert.strictEqual(h.active(a).length, 1)
  await h.create(a) // Creation/backfill can overlap and must not duplicate mounts.

  const b = h.newAgent('b', project('b'))
  const empty = h.newAgent('empty', project('empty'))
  const list = await h.rpc('list', { sessionId: 'b' })
  assert.strictEqual(list.value.projectMcps[0].serverName, 'tool')
  assert.deepStrictEqual(h.active(b), [], 'listing config does not spawn an MCP server')
  fs.symlinkSync(project('a'), project('alias-a'), 'junction')
  const a2 = h.newAgent('a2', project('alias-a'))
  await Promise.all([h.create(b), h.create(a2), h.create(empty)])
  const args = agent => h.active(agent).map(([, c]) => c.args)
  assert.deepStrictEqual([args(a), args(a2), args(b), args(empty)], [[['a']], [['a']], [['b']], []])

  const payload = { id: 'project:tool', serverName: 'tool', scope: 'project', sessionId: 'a', configPath: config(project('a')) }
  const toggleOff = await h.rpc('toggle-mcp', { ...payload, enabled: false })
  assert.strictEqual(toggleOff.ok, true)
  assert.strictEqual(JSON.parse(fs.readFileSync(payload.configPath, 'utf8')).mcpServers.tool.disabled, true)
  assert.deepStrictEqual([args(a), args(a2), args(b)], [[], [], [['b']]])
  assert.deepStrictEqual(h.disposed.sort(), ['a', 'a2'])

  const toggleOn = await h.rpc('toggle-mcp', { ...payload, enabled: true })
  assert.strictEqual(toggleOn.ok, true)
  assert.strictEqual(JSON.parse(fs.readFileSync(payload.configPath, 'utf8')).mcpServers.tool.disabled, undefined)
  assert.deepStrictEqual([args(a), args(a2), args(b)], [[['a']], [['a']], [['b']]])

  h.remove(a)
  assert.deepStrictEqual([args(a), args(a2), args(b)], [[], [['a']], [['b']]])
  await h.dispose()
  assert.deepStrictEqual([args(a2), args(b)], [[], []])
})

test('project MCP keeps compatibility with existing public tool names', () => {
  const cwd = path.resolve('project')
  const serverName = plugin.toScopedServerName('a'.repeat(40), cwd)
  assert.match(serverName, /^a{27}-[a-f0-9]{4}$/)
  assert.strictEqual(serverName.slice(-4), plugin.getProjectHash(cwd))
})

test('global MCP: turning off a global MCP immediately disposes its running fiber in Cordis', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-global-dispose-'))
  const dshHome = path.join(tmpRoot, 'global-dsh')
  const globalPatchPath = path.join(dshHome, 'cordis.patch.yml')

  const previousDshHome = process.env.DSH_HOME

  try {
    process.env.DSH_HOME = dshHome
    fs.mkdirSync(dshHome, { recursive: true })
    fs.writeFileSync(
      globalPatchPath,
      `- insert:
    - id: mcp-global-test
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: global-live-tool
`,
      'utf8'
    )

    let disposedCalled = false
    const mockGlobalFiber = {
      config: { serverName: 'global-live-tool' },
      dispose() {
        disposedCalled = true
      },
    }

    const mockMcpClientRuntime = {
      name: '@deepseek-ai/dsh-mcp-client',
      fibers: [mockGlobalFiber],
    }

    let rpcHandler = null
    const mockCtx = {
      root: {
        registry: {
          values() {
            return [mockMcpClientRuntime]
          },
        },
      },
      get(name) {
        if (name === 'connection') {
          return {
            rpc: {
              handle(channel, handler) {
                if (channel === '/mcp-skill-manager') rpcHandler = handler
              },
            },
          }
        }
        return undefined
      },
    }

    plugin.apply(mockCtx)

    // Toggle global MCP to disabled: false
    const toggleRes = await rpcHandler('toggle-mcp', {
      id: 'global:mcp-global-test',
      serverName: 'global-live-tool',
      enabled: false,
      scope: 'global',
      configPath: globalPatchPath,
    })

    assert.strictEqual(toggleRes.ok, true)
    // Verify file written
    const content = fs.readFileSync(globalPatchPath, 'utf8')
    assert.ok(content.includes('disabled: true'))

    // Verify active global fiber was immediately disposed!
    assert.strictEqual(disposedCalled, true, 'Global fiber must be disposed when toggled off!')
  } finally {
    if (previousDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousDshHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('MCP mode can change while disabled in JSON and YAML without changing the switch or other fields', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'manager-mcp-modes-'))
  try {
    const jsonPath = path.join(root, 'mcp.json')
    const yamlPath = path.join(root, 'cordis.patch.yml')
    fs.writeFileSync(jsonPath, JSON.stringify({ mcpServers: { probe: { command: 'fixture', disabled: true } } }))
    fs.writeFileSync(yamlPath, '# keep this comment\n- insert:\n    - id: mcp-probe\n      name: "@deepseek-ai/dsh-mcp-client"\n      disabled: true\n      config:\n        serverName: probe\n        command: fixture\n')
    const allowed = { projectRoot: root, projectConfigPaths: [jsonPath], globalPatchPath: yamlPath }
    for (const [scope, configPath, read, id] of [
      ['project', jsonPath, plugin.readMcpsFromJsonFile, 'project:probe'],
      ['global', yamlPath, plugin.readMcpsFromFile, 'global:mcp-probe'],
    ]) {
      const payload = { id, scope, configPath, serverName: 'probe' }
      await plugin.toggleMcp(allowed, { ...payload, exposure: 'deferred' })
      let [record] = await read(configPath, scope)
      assert.equal(record.exposure, 'deferred')
      assert.equal(record.enabled, false)
      await plugin.toggleMcp(allowed, { ...payload, enabled: true })
      ;[record] = await read(configPath, scope)
      assert.equal(record.exposure, 'deferred')
      assert.equal(record.enabled, true)
      assert.equal(record.command, 'fixture')
    }
    assert.match(fs.readFileSync(yamlPath, 'utf8'), /# keep this comment/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('linked skills scan and toggle without moving the source', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'linked-skills-'))
  const previous = process.env.DSH_HOME
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    fs.rmSync(home, { recursive: true, force: true })
  })
  process.env.DSH_HOME = home
  const dir = path.join(home, 'skills')
  const source = path.join(dir, '.system')
  fs.mkdirSync(source, { recursive: true })
  const md = path.join(source, 'SKILL.md')
  fs.writeFileSync(md, '---\nname: linked\n---\n')
  fs.symlinkSync('.system', path.join(dir, 'bundle'), 'dir')
  fs.symlinkSync(md, path.join(dir, 'flat.md'))
  fs.symlinkSync('missing', path.join(dir, 'broken.md'))
  fs.symlinkSync('loop', path.join(dir, 'loop'), 'dir')
  let rpc
  plugin.apply({ get: name => name === 'connection' ? {
    rpc: { handle(channel, handler) { if (channel === '/mcp-skill-manager') rpc = handler } },
  } : undefined })
  const list = async () => (await rpc('list', { sessionId: 'links' })).value.globalSkills
  const items = await list()
  assert.deepStrictEqual(items.map(i => i.filename).sort(), ['bundle', 'flat.md'])
  for (const item of items) {
    assert.strictEqual(item.name, 'linked')
    const target = fs.realpathSync(item.path)
    for (const enabled of [false, true]) {
      const current = (await list()).find(i => i.filename === item.filename)
      const result = await rpc('toggle-skill', { ...current, enabled })
      assert.ok(result.ok, result.error)
      assert.ok(fs.lstatSync(result.value.newPath).isSymbolicLink())
      assert.strictEqual(fs.realpathSync(result.value.newPath), target)
    }
  }
})
