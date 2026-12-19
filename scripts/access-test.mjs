// Offline test for Cloudflare Access JWT acceptance: node --experimental-strip-types scripts/access-test.mjs
import worker from '../src/index.ts'
import assert from 'node:assert/strict'

const team = 'team.cloudflareaccess.com'
const aud = 'aud-tag-1'
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }
const b64 = (bytes) => Buffer.from(bytes).toString('base64url')
const enc = (value) => b64(new TextEncoder().encode(JSON.stringify(value)))
async function mint(claims, key = pair.privateKey, header = { alg: 'RS256', kid: 'k1' }) {
	const head = enc(header), body = enc(claims), signed = new TextEncoder().encode(`${head}.${body}`)
	return `${head}.${body}.${b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, signed))}`
}

let upstream = 0, certFetches = 0, upstreamHeaders
globalThis.fetch = async (input, init) => {
	const url = String(input)
	if (url === `https://${team}/cdn-cgi/access/certs`) { certFetches++; return Response.json({ keys: [jwk] }) }
	upstream++; upstreamHeaders = new Headers(init?.headers); return new Response('{"jsonrpc":"2.0","id":1,"result":{}}', { headers: { 'content-type': 'application/json' } })
}
const env = { MCP_TOKEN: 'static-token', DMM_API_KEY: 'dmm', TB_KEY: 'tb', ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: aud }
const call = (headers, e = env) => worker.fetch(new Request('https://x/mcp', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' }), e)
const now = Math.floor(Date.now() / 1000)
const good = { iss: `https://${team}`, aud: [aud], exp: now + 600, nbf: now - 10 }

assert.equal((await call({ authorization: 'Bearer static-token' })).status, 200, 'static token still works')
assert.equal((await call({})).status, 401, 'no credential')
const ok = await call({ 'cf-access-jwt-assertion': await mint(good) })
assert.equal(ok.status, 200, 'valid access jwt'); assert.equal(upstreamHeaders.get('x-api-key'), 'dmm'); assert.equal(upstreamHeaders.get('x-tb-key'), 'tb')
assert.ok(!upstreamHeaders.has('cf-access-jwt-assertion'), 'jwt is not forwarded to DMM')
assert.equal(certFetches, 1, 'keys fetched once and cached')
assert.equal((await call({ 'cf-access-jwt-assertion': await mint({ ...good, exp: now - 5 }) })).status, 401, 'expired')
assert.equal((await call({ 'cf-access-jwt-assertion': await mint({ ...good, aud: ['other'] }) })).status, 401, 'wrong audience')
assert.equal((await call({ 'cf-access-jwt-assertion': await mint({ ...good, iss: 'https://evil.example' }) })).status, 401, 'wrong issuer')
assert.equal((await call({ 'cf-access-jwt-assertion': await mint(good, other.privateKey) })).status, 401, 'signed with another key')
assert.equal((await call({ 'cf-access-jwt-assertion': await mint(good, pair.privateKey, { alg: 'none', kid: 'k1' }) })).status, 401, 'alg not RS256')
assert.equal((await call({ 'cf-access-jwt-assertion': await mint(good, pair.privateKey, { alg: 'RS256', kid: 'unknown' }) })).status, 401, 'unknown kid')
assert.equal((await call({ 'cf-access-jwt-assertion': 'garbage' })).status, 401, 'malformed')
const noAccess = { MCP_TOKEN: 'static-token', DMM_API_KEY: 'dmm' }
assert.equal((await call({ 'cf-access-jwt-assertion': await mint(good) }, noAccess)).status, 401, 'JWT ignored unless ACCESS_* are set')
assert.equal((await call({ authorization: 'Bearer static-token' }, noAccess)).status, 200, 'static token works without ACCESS_*')
console.log('access tests passed')
