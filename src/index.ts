// Single-key front door for DMM's MCP server (https://debridmediamanager.com/mcp).
// A client sends one bearer token. The Worker adds DMM's own key headers from
// Cloudflare secrets and forwards the request unchanged.

interface Env {
	MCP_TOKEN: string
	DMM_API_KEY: string
	TB_KEY?: string
	RD_KEY?: string
	AD_KEY?: string
	/** Premiumize and Offcloud keys are linked to DMM for search only, like TB_KEY. */
	PM_KEY?: string
	OC_KEY?: string
	/** Cloudflare Access team domain, e.g. myteam.cloudflareaccess.com (plain variable). */
	ACCESS_TEAM_DOMAIN?: string
	/** Audience tag of the Access application that fronts the OAuth hostname (plain variable). */
	ACCESS_AUD?: string
}

const UPSTREAM = 'https://debridmediamanager.com/api/mcp'

async function sameToken(a: string, b: string): Promise<boolean> {
	const enc = new TextEncoder()
	const [x, y] = await Promise.all([a, b].map(async value => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value)))))
	let diff = 0
	for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
	return diff === 0
}

/** The credential a client sent: Bearer token, x-api-key, or HTTP Basic (user:password). */
function presented(request: Request): string {
	const header = request.headers.get('authorization') ?? ''
	const bearer = /^Bearer\s+(.+)$/i.exec(header)
	if (bearer) return bearer[1]
	const basic = /^Basic\s+([A-Za-z0-9+/=_-]+)$/i.exec(header)
	if (basic) {
		try {
			const bytes = Uint8Array.from(atob(basic[1].replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
			return new TextDecoder().decode(bytes)
		} catch { return '' }
	}
	return request.headers.get('x-api-key') ?? ''
}

// Cloudflare Access: when ACCESS_TEAM_DOMAIN and ACCESS_AUD are set, a request that carries a valid
// Cf-Access-Jwt-Assertion is accepted too. Cloudflare Access runs the OAuth flow (Managed OAuth) and
// signs this JWT; the Worker only verifies it against Cloudflare's published keys.
type Jwk = JsonWebKey & { kid?: string }
let jwks: { team: string; keys: Jwk[]; fetchedAt: number } | undefined

async function accessKeys(team: string, refresh: boolean): Promise<Jwk[]> {
	if (!refresh && jwks && jwks.team === team && Date.now() - jwks.fetchedAt < 3_600_000) return jwks.keys
	const response = await fetch(`https://${team}/cdn-cgi/access/certs`)
	if (!response.ok) return jwks?.team === team ? jwks.keys : []
	const keys = ((await response.json()) as { keys?: Jwk[] }).keys ?? []
	jwks = { team, keys, fetchedAt: Date.now() }
	return keys
}

function b64url(value: string): Uint8Array {
	return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
}

async function validAccessJwt(request: Request, env: Env): Promise<boolean> {
	const token = request.headers.get('cf-access-jwt-assertion')
	if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return false
	try {
		const [head, body, signature] = token.split('.')
		if (!head || !body || !signature) return false
		const header = JSON.parse(new TextDecoder().decode(b64url(head))) as { alg?: string; kid?: string }
		if (header.alg !== 'RS256' || !header.kid) return false
		const team = env.ACCESS_TEAM_DOMAIN
		let key = (await accessKeys(team, false)).find(candidate => candidate.kid === header.kid)
		if (!key) key = (await accessKeys(team, true)).find(candidate => candidate.kid === header.kid)
		if (!key) return false
		const cryptoKey = await crypto.subtle.importKey('jwk', key, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
		const signed = new TextEncoder().encode(`${head}.${body}`)
		if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, b64url(signature), signed))) return false
		const claims = JSON.parse(new TextDecoder().decode(b64url(body))) as { iss?: string; aud?: string | string[]; exp?: number; nbf?: number }
		const now = Math.floor(Date.now() / 1000)
		const audiences = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : []
		return claims.iss === `https://${team}` && audiences.includes(env.ACCESS_AUD) && typeof claims.exp === 'number' && claims.exp > now && (claims.nbf === undefined || claims.nbf <= now + 30)
	} catch {
		return false
	}
}

// Provider keys DMM can hold for search (cached marking). Real-Debrid and AllDebrid are not linkable.
const LINKABLE = [['tb', 'TB_KEY'], ['pm', 'PM_KEY'], ['oc', 'OC_KEY']] as const
const DMM_ORIGIN = 'https://debridmediamanager.com'
let nextSync = 0

/** DMM shows a stored key as its first and last four characters, when the key is longer than 12. */
function sameHint(hint: string, key: string): boolean {
	return key.length > 12 ? hint.startsWith(key.slice(0, 4)) && hint.endsWith(key.slice(-4)) : true
}

/**
 * Makes DMM hold the provider keys held here, so search marks what is cached on them.
 * Authenticates with the DMM key, reads what is linked and writes only a missing or changed
 * key. Runs at most once an hour (a few seconds after a rate limit) and never throws.
 */
async function syncProviderKeys(env: Env): Promise<void> {
	const wanted = LINKABLE.map(([service, name]) => [service, env[name]?.trim() ?? ''] as const).filter(([, key]) => key)
	if (!wanted.length || Date.now() < nextSync) return
	nextSync = Date.now() + 3_600_000
	const url = `${DMM_ORIGIN}/api/sponsor/provider-key`
	const headers = { 'content-type': 'application/json', 'x-api-key': env.DMM_API_KEY }
	try {
		const list = await fetch(url, { headers })
		if (list.status === 429) { nextSync = Date.now() + 5_000; return }
		if (!list.ok) return
		const linked = ((await list.json()) as { linked?: { service: string; hint: string }[] }).linked ?? []
		for (const [service, key] of wanted) {
			if (linked.some(row => row.service === service && sameHint(row.hint, key))) continue
			const put = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ service, apiKey: key }) })
			if (put.status === 429) { nextSync = Date.now() + 5_000; return }
		}
	} catch {
		nextSync = Date.now() + 600_000
	}
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

/**
 * One line for the Worker log saying who called and what for: the client's name from `initialize`,
 * and for a tool call its name and arguments. Anything named like a credential is redacted and
 * values are cut short. The request itself is forwarded untouched.
 */
function auditLine(request: Request, via: 'token' | 'oauth', body: string | undefined): string {
	const agent = (request.headers.get('user-agent') ?? '').slice(0, 60)
	const parts: string[] = []
	try {
		const parsed = JSON.parse(body ?? 'null')
		for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
			if (!message || typeof message !== 'object' || typeof message.method !== 'string') continue
			if (message.method === 'initialize') {
				const info = message.params?.clientInfo
				parts.push(`initialize client=${String(info?.name ?? '?').slice(0, 40)} ${String(info?.version ?? '').slice(0, 20)}`.trim())
			} else if (message.method === 'tools/call') {
				const args = Object.entries(message.params?.arguments ?? {}).map(([key, value]) =>
					`${key}=${/key|token|secret|password|authorization/i.test(key) ? '<redacted>' : String(typeof value === 'object' ? JSON.stringify(value) : value).slice(0, 80)}`)
				parts.push(`tools/call ${String(message.params?.name ?? '?').slice(0, 60)} ${args.join(' ')}`.trim().slice(0, 400))
			} else parts.push(message.method.slice(0, 40))
		}
	} catch {
		parts.push('unparsed')
	}
	return `mcp via=${via} ua="${agent}" ${parts.join(' | ')}`
}

export default {
	async fetch(request: Request, env: Env, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> {
		const url = new URL(request.url)

		// Public discovery: an agent that finds the bare domain learns how to connect.
		if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/llms.txt')) {
			const endpoint = `${url.origin}/mcp`
			if (url.pathname === '/llms.txt') {
				return new Response([
					'# DMM MCP',
					'',
					'Debrid Media Manager MCP server: search releases, check what is cached and manage Real-Debrid, TorBox or AllDebrid libraries.',
					'',
					`Endpoint: POST ${endpoint} (Streamable HTTP, JSON-RPC, no sessions)`,
					'Auth: Authorization: Bearer <api-key>',
					'Protocol versions: 2025-11-25, 2025-06-18, 2025-03-26',
					'',
					'Claude Code:',
					`claude mcp add --transport http dmm ${endpoint} --header "Authorization: Bearer $DMM_MCP_KEY"`,
					'',
					'Then call tools/list to see every tool.',
					'',
				].join('\n'), { headers: { 'content-type': 'text/plain; charset=utf-8' } })
			}
			return json({
				name: 'dmm',
				description: 'Debrid Media Manager MCP',
				mcp_endpoint: endpoint,
				transport: 'streamable-http',
				protocol_versions: ['2025-11-25', '2025-06-18', '2025-03-26'],
				auth: { type: 'api_key', header: 'Authorization', scheme: 'Bearer', example: 'Authorization: Bearer <api-key>' },
				llms_txt: `${url.origin}/llms.txt`,
			})
		}
		// No OAuth here: say so plainly, so a client does not wait for a sign-in flow.
		if (url.pathname.startsWith('/.well-known/')) return json({ error: 'not_found' }, 404)

		if (!env.MCP_TOKEN || !env.DMM_API_KEY) return json({ error: 'not configured' }, 503)
		const token = presented(request)
		const viaOauth = await validAccessJwt(request, env)
		if (!viaOauth && (!token || !(await sameToken(token, env.MCP_TOKEN)))) {
			return json(
				{ error: 'invalid_token', error_description: 'Send your API key as: Authorization: Bearer <api-key>' },
				401,
				{ 'www-authenticate': 'Bearer realm="dmmmcp"' },
			)
		}

		const body = request.method === 'POST' ? await request.text() : undefined
		console.log(auditLine(request, viaOauth ? 'oauth' : 'token', body))

		const headers = new Headers({
			'content-type': request.headers.get('content-type') ?? 'application/json',
			accept: request.headers.get('accept') ?? 'application/json, text/event-stream',
			'x-api-key': env.DMM_API_KEY,
		})
		for (const [name, value] of [['x-tb-key', env.TB_KEY], ['x-rd-key', env.RD_KEY], ['x-ad-key', env.AD_KEY]] as const) {
			if (value) headers.set(name, value)
		}
		const protocol = request.headers.get('mcp-protocol-version')
		if (protocol) headers.set('mcp-protocol-version', protocol)

		if (ctx) ctx.waitUntil(syncProviderKeys(env))
		const upstream = await fetch(UPSTREAM, { method: request.method, headers, body })
		const out = new Headers()
		for (const name of ['content-type', 'mcp-protocol-version', 'retry-after']) {
			const value = upstream.headers.get(name)
			if (value) out.set(name, value)
		}
		return new Response(upstream.status === 202 || upstream.status === 204 ? null : upstream.body, { status: upstream.status, headers: out })
	},
}
