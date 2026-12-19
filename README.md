# DMM MCP Proxy

A single-key front door for the [Debrid Media Manager MCP server](https://github.com/debridmediamanager/debrid-media-manager/blob/main/docs/mcp.md) as a Cloudflare Worker. Clients send one token. The Worker adds your DMM and debrid keys and forwards the request to DMM unchanged.

> [!IMPORTANT]
> DMM's MCP server is for DMM sponsors and needs your DMM API key from [gatekeeper](https://gatekeeper.debridmediamanager.com).

Setup uses the [Cloudflare CLI](https://developers.cloudflare.com/), `cf`. Replace `<…>` placeholders and never commit secrets.

## Deploy

Pick one. Both deploy the same Worker.

**Standard config:** `cloudflare.config.ts` is a generic template with no account or domain. It deploys a Worker named `dmmmcp` to `workers.dev`:

```
cf deploy
```

**Personal config:** copy `cloudflare.config.example.ts` to `cloudflare.personal.config.ts` (gitignored) and set `accountId` and `domains`. Then deploy with the `personal` mode:

```
cf deploy --mode personal
```

Either way the Worker answers at `https://dmmmcp.<username>.workers.dev` or at your custom domain.

## Secrets

Cloudflare keeps secret values out of config files. After the first deploy set each one with the Cloudflare CLI, `cf`:

```
cf workers secrets update MCP_TOKEN --worker dmmmcp --type secret_text --text "$MCP_TOKEN"
cf workers secrets update DMM_API_KEY --worker dmmmcp --type secret_text --text "$DMM_API_KEY"
cf workers secrets update TB_KEY --worker dmmmcp --type secret_text --text "$TB_KEY"
```

`MCP_TOKEN` is a long random token that clients send. `RD_KEY` and `AD_KEY` are optional. Secrets survive later deploys. The Worker answers `503` until `MCP_TOKEN` and `DMM_API_KEY` are set.

## OAuth With Cloudflare Access

Some clients, such as ChatGPT connectors, accept only OAuth. Cloudflare Access can run the OAuth flow for a second hostname with [Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/), so the Worker needs no OAuth code of its own. The original hostname keeps working with the static token.

1. Add a second hostname to `domains` in your personal config and deploy.
2. Create the Access application. Save this as `app.json`, then run `cf zero-trust access applications create --body "$(cat app.json)"`:

   ```json
   {"type":"self_hosted","name":"dmm-mcp OAuth","domain":"<oauth.your.domain>","self_hosted_domains":["<oauth.your.domain>"],
    "destinations":[{"type":"public","uri":"<oauth.your.domain>"}],"session_duration":"24h",
    "policies":[{"id":"<access policy id>","precedence":1}],
    "oauth_configuration":{"enabled":true,"dynamic_client_registration":{"enabled":true,
      "allowed_uris":["https://chatgpt.com/connector/oauth/*","https://chatgpt.com/connector_platform_oauth_redirect"]}}}
   ```

   Find policy ids with `cf zero-trust access policies list`.
3. Add two plain variables to the config. They are not secrets: `ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`) and `ACCESS_AUD` (the `aud` returned in step 2). Deploy again.

The Worker accepts a request on either hostname when it carries the static token or a valid `Cf-Access-Jwt-Assertion` signed by your Access team. Point the connector at `https://<oauth.your.domain>/mcp`.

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
