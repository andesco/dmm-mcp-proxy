# DMM MCP Proxy

A single-key front door for the [Debrid Media Manager MCP server](https://github.com/debridmediamanager/debrid-media-manager/blob/main/docs/mcp.md) as a Cloudflare Worker. Agents send one token. The Worker adds your DMM and debrid keys and forwards the request to DMM unchanged.

> [!NOTE]
> DMM's MCP server is for DMM sponsors and needs your DMM API key. Get it on [gatekeeper](https://gatekeeper.debridmediamanager.com).

## Why

DMM wants a different header for each key: `x-api-key` plus `x-tb-key`, `x-rd-key` or `x-ad-key`. Many MCP clients can send only one secret. This Worker takes that one secret and holds the rest.

## Setup

1. Copy `cloudflare.config.example.ts` to `cloudflare.personal.config.ts` and fill in your account and domain.
2. Create `.env.secrets` (both files are gitignored):

   ```
   MCP_TOKEN=<your own token>
   DMM_API_KEY=<DMM sponsor key>
   TB_KEY=<TorBox key>
   ```

   `RD_KEY` and `AD_KEY` are optional. Declare each one you use in the config with `bindings.secret()`.
3. Deploy with `npm run deploy:personal`.

## Connect

Endpoint: `POST https://<your.domain>/mcp` (Streamable HTTP, no sessions)

```bash
claude mcp add --transport http dmm https://<your.domain>/mcp \
  --header "Authorization: Bearer $DMM_MCP_KEY"
```

`GET /` and `GET /llms.txt` are public and describe the endpoint for agents. The token also works as HTTP Basic auth (`user:password` as the token) and as an `x-api-key` header. Every DMM tool is passed through, including add and delete.

## Browser Integrity Check

Cloudflare's Browser Integrity Check can ban non-browser MCP clients with `403` and error `1010` before a request reaches the Worker. Skip it for the endpoint with a configuration rule:

- Dashboard: **Rules → Configuration Rules → Create rule**
- Expression: `http.host eq "<your.domain>" and http.request.uri.path eq "/mcp"`
- Setting: **Browser Integrity Check: Off**

## Security

- The token is the only guard. It can add and delete torrents in your libraries, so use a long random value. A guessable token is open to anyone who finds the URL.
- Tokens are compared in constant time. Failed attempts are not rate limited by the Worker. Add a Cloudflare rate limiting rule on `/mcp` if you want one.
- The upstream address is fixed. Clients cannot make the Worker call other hosts.
- Keys live only in Cloudflare secrets. They are never logged or returned.
- `/.well-known/*` returns `404` because there is no OAuth flow.
