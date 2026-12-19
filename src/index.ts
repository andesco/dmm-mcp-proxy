// Single-key front door for DMM's MCP server (https://debridmediamanager.com/mcp).
// A client sends one bearer token. The Worker adds DMM's own key headers from
// Cloudflare secrets and forwards the request unchanged.

interface Env {
	MCP_TOKEN: string
	DMM_API_KEY: string
	TB_KEY?: string
	RD_KEY?: string
	AD_KEY?: string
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

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		if (!env.MCP_TOKEN || !env.DMM_API_KEY) return json({ error: 'not configured' }, 503)
		const token = presented(request)
		if (!token || !(await sameToken(token, env.MCP_TOKEN))) {
			return json({ error: 'unauthorized' }, 401, { 'www-authenticate': 'Bearer' })
		}

		const body = request.method === 'POST' ? await request.text() : undefined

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

		const upstream = await fetch(UPSTREAM, { method: request.method, headers, body })
		const out = new Headers()
		for (const name of ['content-type', 'mcp-protocol-version', 'retry-after']) {
			const value = upstream.headers.get(name)
			if (value) out.set(name, value)
		}
		return new Response(upstream.status === 202 || upstream.status === 204 ? null : upstream.body, { status: upstream.status, headers: out })
	},
}
