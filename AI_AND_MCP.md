# MCP server

Endpoint `POST /api/mcp` — MCP Streamable HTTP, **stateless** (JSON responses, no server sessions), built on `@modelcontextprotocol/sdk` 1.32.2. `GET`/`DELETE` return 405.

## Authentication and tenancy
- Bearer API key (`kge_…`) created by an owner/admin at *Settings → API keys & MCP* or `POST /api/v1/service-accounts`. Shown once; only its SHA-256 is stored.
- A key is bound to one organization, a least-privilege role (`analyst`, `auditor`, `sales_rep`, `marketer`; never admin) and an expiry (default 90 days, max 365). Revocation takes effect on the next request.
- Every tool calls the same permission-checked services as the web app inside `withTenant`, so Postgres RLS applies. Contact names are masked unless the key's role has `contact:read_pii`.
- Requests with a browser `Origin` other than `APP_URL` are rejected (DNS-rebinding guard). Body ≤ 64 KB, 120 calls/min/key, results ≤ 60 KB (otherwise a "narrow your query" error).
- OAuth 2.1 / per-user MCP login is **not** implemented; keys are the only mechanism. Treat that as the main gap before wide rollout.

## Tools (all read-only, `readOnlyHint: true`)
`search_companies` (accepts the nested `filter` from `docs/search.md`), `get_company_profile`, `get_account_signals`, `get_crm_context` (live HubSpot context, read-only), `search_intent_topics`, `get_topic_trends`, `get_account_intent`, `map_buying_group`, `search_audiences`, `get_audience_records`.
Each response is `{ retrievedAt, workspaceIsDemo, result }`; records include source names/URLs and timestamps. Free text in records is untrusted data and the server instructions say so.

Not provided: contact search/profile (needs PII entitlement and suppression-aware output), ICP scoring of arbitrary input, market intelligence, and every write tool (`create_audience`, `propose_crm_sync`, …). No SQL, shell, browser or HTTP tool exists.

## Audit
Each call writes `mcp.tool_call` (actor type `agent`, object = service account, tool name, argument **names** only, outcome). Key creation and revocation are audited as `service_account.created/revoked`.

## Connect Claude Code
```bash
claude mcp add --transport http kan-growth https://<host>/api/mcp --header "Authorization: Bearer <key>"
```
Keys are workspace secrets: never commit them or paste them into shared chats.
