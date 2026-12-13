import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import { createScope } from '@deepseek-ai/dsh-scope'
import { loadModeRuntime } from '../src/code-mode.ts'

function definition(name) {
  return { name, description: name, parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] }, execute: async () => name }
}
async function fixture(t, ptc = false) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const sections = new Map()
  for (const key of ["systemPrompt", "loader", "ptcRuntime"]) ctx.provide(key)
  ctx.set("systemPrompt", { tools() {}, getSectionOrder: () => 0, section(s) { sections.set(s.name,s); return () => sections.delete(s.name) } })
  ctx.set("ptcRuntime", { language: 'typescript', programFormat: 'module' })
  ctx.set("loader", { import: name => import(name) })
  ctx.set('tools', new ToolsService(ctx))
  ctx.tools.setRoot(ptc ? new PtcToolRegistry(ctx, {name:'run_code'}) : new NativeToolRegistry())
  for (const name of ['read', 'write', 'mcp__demo__one', 'hidden']) ctx.tools.register(definition(name))
  const agent = { session: { id: 'one', header:{} } }
  agent.ctx = createScope(ctx,agent).ctx
  agent.ctx.tools.restrict({deny:['hidden']})
  const attach = await loadModeRuntime(ctx)
  const policy = { settings: new Map([['read',{exposure:'direct'}],['write',{exposure:'deferred'}]]), servers:new Map([['mcp__demo__','codemode']]) }
  const modes = attach(agent,policy)
  const capture = () => ToolStep.capture(ctx.tools,agent)
  const names = () => capture().declarations.map(d=>d.name)
  const prompt = step => sections.get('mcp-skill-manager:modes').text({toolStep:step})
  return {ctx,agent,attach,policy,modes,capture,names,prompt}
}
for(const ptc of [false,true]) test(`rc.1 ${ptc?'PTC':'Native'}: scoped modes, step admission, live switches and detach`,async t=>{
  const {ctx,agent,attach,policy,modes,capture,names,prompt} = await fixture(t,ptc)
  assert.equal(modes.defaultExposure(),ptc?'codemode':'direct')
  assert.deepEqual(names(),['read','tool_search','run_code'])
  assert.ok(!modes.builtins().some(d=>d.name==='hidden'))
  const before = capture()
  const text = prompt(before)
  assert.match(text,/available-deferred-tools>\nwrite/)
  assert.match(text,/mcp_catalog/)
  assert.match(text,/mcp__demo__one/)
  assert.doesNotMatch(text,/hidden/)
  const search = ctx.tools.get('tool_search',agent)
  await search.execute({name:'write'},{agent,toolStep:before})
  assert.equal(before.declares(ctx.tools.get('write',agent)),false)
  assert.ok(names().includes('write'))
  policy.settings.set('write',{disabled:true,exposure:'deferred'})
  policy.servers.set('mcp__demo__','direct')
  policy.settings.set('run_code',{disabled:true})
  modes.update(policy)
  assert.deepEqual(names(),['read','mcp__demo__one'])
  assert.deepEqual(ctx.tools.getAll().map(d=>d.name),ptc?['run_code']:['read','write','mcp__demo__one','hidden'])
  modes.detach()
  assert.deepEqual(names(),ptc?['run_code']:['read','write','mcp__demo__one'])
  const next = attach(agent,policy)
  assert.deepEqual(names(),['read','mcp__demo__one'])
  next.detach()
})
