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

`MCP_TOKEN` is a long random token that clients send. Secrets survive later deploys. The Worker answers `503` until `MCP_TOKEN` and `DMM_API_KEY` are set.

Provider keys are secrets too: `TB_KEY` (TorBox), `RD_KEY` (Real-Debrid), `AD_KEY` (AllDebrid), `PM_KEY` (Premiumize) and `OC_KEY` (Offcloud). Search needs only `DMM_API_KEY`.

> [!IMPORTANT]
> Saving a debrid key on DMM is not enough to manage a library through this proxy. DMM’s MCP server does not use saved keys for list, add, delete or download links. Set `TB_KEY`, `RD_KEY` or `AD_KEY` as a Cloudflare secret for each library you want to manage, and the Worker sends it with every request.

When `TB_KEY`, `PM_KEY` or `OC_KEY` is set, the Worker also links it to your DMM account through the DMM API with your DMM key, at most once an hour and only when it is missing or changed. That is what lets search mark releases cached on that provider, so you do not need to link keys on the DMM website. Real-Debrid and AllDebrid availability comes from DMM's own records and needs no link.

To link a key by hand instead, or to check what is linked, call the DMM API with only your DMM key (one call every 2 seconds per address):

```
curl -X POST https://debridmediamanager.com/api/sponsor/provider-key -H "x-api-key: $DMM_API_KEY" \
  -H 'Content-Type: application/json' -d '{"service":"tb","apiKey":"'"$TB_KEY"'"}'
curl https://debridmediamanager.com/api/sponsor/provider-key -H "x-api-key: $DMM_API_KEY"
curl -X DELETE https://debridmediamanager.com/api/sponsor/provider-key -H "x-api-key: $DMM_API_KEY" \
  -H 'Content-Type: application/json' -d '{"service":"tb"}'
```

`service` is `tb`, `pm` or `oc`. A removed key is linked again by the Worker within an hour of the next request.

## Clients

Clients authenticate one of two ways. Both reach the same tools.

### API Key

Muse, Claude Code and any client that can set a request header need only the token. Point them at `https://dmmmcp.<username>.workers.dev/mcp` (or your custom domain) and send `Authorization: Bearer <MCP_TOKEN>`:

```
claude mcp add --transport http dmm https://dmmmcp.<username>.workers.dev/mcp --header "Authorization: Bearer $MCP_TOKEN"
```

The token also works as an `x-api-key` header and as HTTP Basic auth (`user:password` as the token). `GET /` and `GET /llms.txt` are public and describe the endpoint. Every DMM tool is passed through, including add and delete.

### OAuth

ChatGPT connectors and Dot accept only OAuth, so they cannot use the token. Cloudflare Access runs the OAuth flow on a second hostname with [Managed OAuth](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/). The Worker needs no OAuth code and the token hostname keeps working.

Cloudflare Access must already be set up with an identity provider and an Access policy. That is the one prerequisite.

1. Add a second hostname to `domains` in your personal config and deploy.
2. Save this as `app.json`, then run `cf zero-trust access applications create --body "$(cat app.json)"`:

   ```json
   {"type":"self_hosted","name":"dmm-mcp OAuth","domain":"<oauth.your.domain>","self_hosted_domains":["<oauth.your.domain>"],
    "destinations":[{"type":"public","uri":"<oauth.your.domain>"}],"session_duration":"24h",
    "policies":[{"id":"<access policy id>","precedence":1}],
    "oauth_configuration":{"enabled":true,"dynamic_client_registration":{"enabled":true,
      "allowed_uris":["https://chatgpt.com/connector/oauth/*","https://chatgpt.com/connector_platform_oauth_redirect"]}}}
   ```

   Find policy ids with `cf zero-trust access policies list`. Add other clients' callback addresses to `allowed_uris`.
3. Add two plain variables to the config. They are not secrets: `ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`) and `ACCESS_AUD` (the `aud` from step 2). Deploy again.
4. In the client add a connector for `https://<oauth.your.domain>/mcp` with OAuth authentication and sign in when asked.

The Worker accepts a request on either hostname when it carries the token or a valid `Cf-Access-Jwt-Assertion` signed by your Access team and issued for this application. Anyone your Access policy allows can use the tools, so keep the policy to people you trust.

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

## Verify

```
curl -s https://dmmmcp.<username>.workers.dev/                                    # public discovery JSON
curl -s -X POST https://dmmmcp.<username>.workers.dev/mcp -H "Authorization: Bearer $MCP_TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'             # 8 tools
```

## Security

- The token and the Access policy are the only guards, and both allow adding and deleting torrents. Use a long random token and a policy limited to you.
- Tokens are compared in constant time. The Worker does not rate limit, so apply the rate limit rule above.
- The upstream address is fixed. Clients cannot make the Worker call other hosts.
- Keys live only in Cloudflare secrets and are never logged or returned.
- Every authorized request writes one line to the Worker log: how the caller signed in (`token` or `oauth`), its user agent, the client name from `initialize`, and for a tool call the tool name and its arguments (anything named like a key, token, secret or password is replaced with `<redacted>`). Read it in the Cloudflare dashboard under the Worker's Logs, or with `cf o11y telemetry query`. It tells you what called, and when, if torrents appear that you did not add.
- `/.well-known/*` returns `404` from the Worker. Cloudflare Access serves the OAuth metadata on the OAuth hostname.
