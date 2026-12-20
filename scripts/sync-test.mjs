// Offline test for linking provider keys to DMM: node --experimental-strip-types scripts/sync-test.mjs
import assert from 'node:assert/strict'

const TB = 'abcd1234567890wxyz'
const calls = []
let linked = [], limited = false, linkOk = true
globalThis.fetch = async (input, init = {}) => {
	const url = String(input), method = init.method ?? 'GET'
	if (url.endsWith('/api/mcp')) return new Response('{}', { headers: { 'content-type': 'application/json' } })
	calls.push(`${method} ${url.replace('https://debridmediamanager.com', '')}`)
	if (init.headers?.['x-api-key'] !== (linkOk ? 'dmm' : 'bad')) return new Response('{}', { status: 401 })
	if (limited) return new Response('{}', { status: 429 })
	if (method === 'POST') { const b = JSON.parse(init.body); linked = [...linked.filter(r => r.service !== b.service), { service: b.service, hint: b.apiKey.slice(0, 4) + '••••••••' + b.apiKey.slice(-4) }]; return Response.json({ linked }) }
	return Response.json({ linked })
}
const load = async () => (await import(`../src/index.ts?${Math.random()}`)).default
const run = async (worker, env) => { const pending = []; const r = await worker.fetch(new Request('https://x/mcp', { method: 'POST', headers: { authorization: 'Bearer t' }, body: '{}' }), env, { waitUntil: p => pending.push(p) }); await Promise.all(pending); return r }
const base = { MCP_TOKEN: 't', DMM_API_KEY: 'dmm' }

// Not linked: one POST.
let w = await load(); linked = []; calls.length = 0
assert.equal((await run(w, { ...base, TB_KEY: TB })).status, 200)
assert.deepEqual(calls, ['GET /api/sponsor/provider-key', 'POST /api/sponsor/provider-key'])
// Already linked with the same key: no write, and throttled to once.
w = await load(); calls.length = 0
await run(w, { ...base, TB_KEY: TB })
assert.deepEqual(calls, ['GET /api/sponsor/provider-key'], 'no write when the hint matches')
calls.length = 0; await run(w, { ...base, TB_KEY: TB }); assert.equal(calls.length, 0, 'throttled')
// Rotated key: written again.
w = await load(); calls.length = 0
await run(w, { ...base, TB_KEY: 'zzzz0000000000qqqq' })
assert.equal(calls.at(-1), 'POST /api/sponsor/provider-key', 'changed key is relinked')
// No provider keys: DMM is never called.
w = await load(); calls.length = 0; await run(w, base); assert.equal(calls.length, 0)
// Rate limited: no write, request still succeeds.
w = await load(); linked = []; limited = true; calls.length = 0
assert.equal((await run(w, { ...base, TB_KEY: TB })).status, 200); assert.ok(!calls.includes('POST /api/sponsor/provider-key'))
limited = false
// DMM refuses the key (not a sponsor): request still succeeds, nothing written.
w = await load(); linkOk = false; calls.length = 0
assert.equal((await run(w, { ...base, TB_KEY: TB })).status, 200); assert.equal(calls.length, 1)
console.log('sync tests passed')
