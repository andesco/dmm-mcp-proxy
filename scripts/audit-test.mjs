// Offline test for the request log line: node --experimental-strip-types scripts/audit-test.mjs
import assert from 'node:assert/strict'

globalThis.fetch = async () => new Response('{}', { headers: { 'content-type': 'application/json' } })
const logs = []
console.log = (...args) => logs.push(args.join(' '))
const worker = (await import('../src/index.ts')).default
const env = { MCP_TOKEN: 'secret-token', DMM_API_KEY: 'dmm-key' }
const send = async (body, headers = {}) => worker.fetch(new Request('https://x/mcp', { method: 'POST', headers: { authorization: 'Bearer secret-token', 'content-type': 'application/json', 'user-agent': 'Python-urllib/3.12', ...headers }, body: JSON.stringify(body) }), env)

await send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'muse', version: '1.2' } } })
assert.match(logs.at(-1), /via=token ua="Python-urllib\/3.12" initialize client=muse 1\.2/)

const hash = 'a'.repeat(40)
await send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'add_torrent', arguments: { hash, apiKey: 'tb-secret-123', note: 'x'.repeat(200) } } })
const line = logs.at(-1)
assert.match(line, new RegExp(`tools/call add_torrent hash=${hash} apiKey=<redacted>`))
assert.ok(!line.includes('tb-secret-123') && !line.includes('secret-token') && !line.includes('dmm-key'), 'a credential reached the log')
assert.ok(line.length < 600, 'the log line is bounded')

await send([{ jsonrpc: '2.0', method: 'notifications/initialized' }])
assert.match(logs.at(-1), /notifications\/initialized/)

// An unauthorized request logs nothing and reaches nothing.
const before = logs.length
const denied = await worker.fetch(new Request('https://x/mcp', { method: 'POST', headers: { authorization: 'Bearer nope' }, body: '{}' }), env)
assert.equal(denied.status, 401); assert.equal(logs.length, before)
console.log = () => undefined
process.stdout.write('audit tests passed\n')
