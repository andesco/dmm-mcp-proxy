// Single-key front door for DMM's MCP server (https://debridmediamanager.com/mcp).
// A client sends one bearer token. The Worker adds DMM's own key headers from
// Cloudflare secrets and forwards the request unchanged.

interface Env {
	MCP_TOKEN: string
	DMM_API_KEY: string
	TB_KEY?: string
	RD_KEY?: string
	AD_KEY?: string
	/** Optional comma separated tool names this proxy refuses. Empty by default: every DMM tool passes through. */
	BLOCKED_TOOLS?: string
}

const UPSTREAM = 'https://debridmediamanager.com/api/mcp'

async function sameToken(a: string, b: string): Promise<boolean> {
	const enc = new TextEncoder()
	const [x, y] = await Promise.all([a, b].map(async value => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value)))))
	let diff = 0
	for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
	return diff === 0
}

function presented(request: Request): string {
	const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '')
	return bearer?.[1] ?? request.headers.get('x-api-key') ?? ''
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

		const blocked = new Set((env.BLOCKED_TOOLS ?? '').split(',').map(name => name.trim()).filter(Boolean))
		if (body && blocked.size) {
			try {
				const message = JSON.parse(body) as { id?: unknown; method?: string; params?: { name?: string } }
				if (message.method === 'tools/call' && message.params?.name && blocked.has(message.params.name)) {
					return json({
						jsonrpc: '2.0',
						id: message.id ?? null,
						result: { isError: true, content: [{ type: 'text', text: `${message.params.name} is disabled on this proxy.` }] },
					})
				}
			} catch { /* not JSON: let DMM answer */ }
		}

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
