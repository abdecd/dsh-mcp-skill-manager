import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.mjs'

test('registry hosts keep their preset and MCP/Skill management without executor overrides', async t => {
  const root = await mkdtemp(join(tmpdir(), 'manager-registry-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const home = join(root, '.agents')
  for (const [key, value] of Object.entries({ DSH_HOME: join(root, '.dsh'), DSH_AGENTS_HOME: home })) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
  await mkdir(join(home, 'skills', 'demo'), { recursive: true })
  await writeFile(join(home, 'skills', 'demo', 'SKILL.md'), '# Demo')
  await writeFile(join(home, 'mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'node', disabled: true } } }))

  let handler, attached
  const unexpected = () => assert.fail('must not override the preset or import legacy executors')
  const services = {
    tools: { getAll: () => [{ name: 'run_code' }], setRoot: unexpected, setHosts: unexpected, selectExecutor: unexpected },
    loader: { import: unexpected },
    connection: { rpc: { handle(_, callback) { handler = callback } } },
    agents: { list: () => [] },
  }
  const ctx = {
    get: name => services[name],
    inject(_, callback) { attached = callback(ctx) },
  }
  await apply(ctx)
  await attached
  const rpc = (endpoint, payload = {}) => handler(endpoint, { ...payload, sessionId: 'demo' })
  const { value } = await rpc('list')
  assert.equal(value.modesAvailable, false)
  assert.deepEqual(value.builtinTools, [])
  assert.equal((await rpc('set-mode', { kind: 'mcp', ...value.globalMcps[0], exposure: 'direct' })).ok, false)
  assert.equal((await rpc('toggle-builtin', { kind: 'builtin', id: 'run_code', enabled: false })).ok, false)
  assert.equal((await rpc('toggle-mcp', { ...value.globalMcps[0], enabled: true })).ok, true)
  assert.equal((await rpc('toggle-skill', { ...value.globalSkills[0], enabled: false })).ok, true)
  const after = await rpc('list')
  assert.equal(after.value.globalMcps[0].enabled, true)
  assert.equal(after.value.globalSkills[0].enabled, false)
})
