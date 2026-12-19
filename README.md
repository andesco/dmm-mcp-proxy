# DMM MCP Proxy

A single-key front door for the [Debrid Media Manager MCP server](https://github.com/debridmediamanager/debrid-media-manager/blob/main/docs/mcp.md) as a Cloudflare Worker. Clients send one token. The Worker adds your DMM and debrid keys and forwards the request to DMM unchanged.

> [!IMPORTANT]
> DMM's MCP server is for DMM sponsors and needs your DMM API key from [gatekeeper](https://gatekeeper.debridmediamanager.com).

Setup uses the [Cloudflare CLI](https://developers.cloudflare.com/) (`cf`). Replace `<…>` placeholders and never commit secrets.

## Files

| File | Tracked | Purpose |
| --- | :-: | --- |
| `cloudflare.config.ts` | yes | generic template with no account or domain |
| `cloudflare.config.example.ts` | yes | copy this to make your own config |
| `cloudflare.personal.config.ts` | no | your account and domain (gitignored) |
| `.env.secrets` | no | your secret values (gitignored) |

## Deploy

1. `cp cloudflare.config.example.ts cloudflare.personal.config.ts` and set `accountId` and `domains`.
2. Write `.env.secrets`:

   ```
   MCP_TOKEN=<long random token>
   DMM_API_KEY=<DMM sponsor key>
   TB_KEY=<TorBox key>
   ```

   `RD_KEY` and `AD_KEY` are optional. Add `bindings.secret()` entries to the config for every secret you use.
3. `cf deploy --mode personal --secrets-file .env.secrets`

Without `--mode` the template deploys a Worker named `dmmmcp` to `workers.dev` with no custom domain: `cf deploy --secrets-file .env.secrets`. Its address is `https://dmmmcp.<username>.workers.dev`.

## Zone Rules

Run both once per zone. They apply only to a custom domain on your own zone, not to `workers.dev`. Write each rules array to a file and pass it with `@file`.

**Browser Integrity Check:** it can ban non-browser MCP clients with `403` and error `1010`. Skip it for the endpoint:

```
cf rulesets entrypoint update http_config_settings -z <zone> --name default --description "Configuration rules" --rules @bic.json
```

```json
[{"action":"set_config","enabled":true,"description":"no BIC on the MCP endpoint",
  "expression":"(http.host eq \"<your.domain>\" and http.request.uri.path eq \"/mcp\")",
  "action_parameters":{"bic":false}}]
```

**Rate limit:** it caps guessing and protects DMM's own limits (120 requests a minute per address):

```
cf rulesets entrypoint update http_ratelimit -z <zone> --name default --description "Rate limiting" --rules @ratelimit.json
```

```json
[{"action":"block","enabled":true,"description":"cap request rate on the MCP endpoint",
  "expression":"(http.host eq \"<your.domain>\" and http.request.uri.path eq \"/mcp\")",
  "ratelimit":{"characteristics":["cf.colo.id","ip.src"],"period":10,"requests_per_period":20,"mitigation_timeout":10}}]
```

Both calls replace the zone's rules for that phase. Run `cf rulesets entrypoint get <phase> -z <zone>` first and merge any rules already there.

## Connect

Endpoint: `POST https://dmmmcp.<username>.workers.dev/mcp` (Streamable HTTP, no sessions)

```
claude mcp add --transport http dmm https://dmmmcp.<username>.workers.dev/mcp --header "Authorization: Bearer $MCP_TOKEN"
```

Use your custom domain instead of `dmmmcp.<username>.workers.dev` if you set one. `GET /` and `GET /llms.txt` are public and describe the endpoint. The token also works as an `x-api-key` header and as HTTP Basic auth (`user:password` as the token). Every DMM tool is passed through, including add and delete.

## Verify

```
curl -s https://dmmmcp.<username>.workers.dev/                                    # public discovery JSON
curl -s -X POST https://dmmmcp.<username>.workers.dev/mcp -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'             # 8 tools
```

## Security

- The token is the only guard and it can add and delete torrents. Use a long random value.
- Tokens are compared in constant time. The Worker does not rate limit, so apply the rate limit rule above.
- The upstream address is fixed. Clients cannot make the Worker call other hosts.
- Keys live only in Cloudflare secrets and are never logged or returned.
- `/.well-known/*` returns `404` because there is no OAuth flow.
