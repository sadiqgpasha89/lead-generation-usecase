# HubSpot connector (M7)

Page: `/app/crm`. API: `/api/v1/crm/hubspot/*`, `/api/v1/accounts/:id/crm`. Webhook: `POST /api/webhooks/hubspot`. MCP: `get_crm_context`.

## Status: implemented against HubSpot's published docs, **not yet run against a live portal**
Endpoints used (checked against developers.hubspot.com on 2026-12-12): `POST /crm/v3/objects/companies/search`, `POST|PATCH|GET /crm/v3/objects/companies[/{id}]`, `GET /crm/v3/properties/companies`, webhook signature v3. Tests use a recorded-shape stand-in for HubSpot. Run the connector against a HubSpot developer sandbox before pointing it at production data.

## Setup
1. In HubSpot create a private app with CRM company read and write scopes; set `HUBSPOT_ACCESS_TOKEN`.
2. Create two **company properties**: `kan_fit_score` (number) and `kan_top_signal` (single-line text). The connector never changes your schema; without them it still creates/links companies but skips those values and tells you.
3. Optional webhooks: create an app with a subscription to company property changes (`lifecyclestage`), target `{APP_URL}/api/webhooks/hubspot`, and set `HUBSPOT_CLIENT_SECRET`.
4. In the app: **CRM (HubSpot) → Connect** (needs `integration:manage`). One workspace per credential; the credential is stored only in the environment (a one-way fingerprint is stored to enforce that). This is a deployment-level token, so it suits one HubSpot portal per deployment; per-workspace token storage is future work.

## What syncs
| Direction | Data | Rule |
|---|---|---|
| App → HubSpot | Company **create** when no company has the account's domain: name, domain, industry, plus the two owned properties | Never creates when several companies share the domain |
| App → HubSpot | Company **update**: only `kan_fit_score` and `kan_top_signal` | Existing HubSpot values for any other property are never touched |
| HubSpot → App | `lifecyclestage` (webhook or on demand) | `customer` marks the account `customer` locally, which blocks outreach. It only adds protection; a later downgrade does not remove it |
| Read only | Owner id, last modified, last contacted via `get_crm_context` | Live call, not stored |

Not synced: contacts, emails, notes, deals. Accounts that are competitors, excluded or archived are never sent; accounts without a domain cannot be matched.

## Safety
Writes need `crm:sync` (owner, admin, marketing manager, sales manager). The UI previews exactly what would change; apply recomputes the plan just before writing and handles at most 25 accounts per run, spaced to stay under HubSpot's search rate limit. Each create/update, connect/disconnect and protection change is audited. Webhooks verify the v3 HMAC and 5-minute timestamp window, are deduplicated by event id, and only use the payload to learn *which* company changed; values are re-read from the API. Client calls use a timeout, bounded jittered retries (429 and 5xx), a circuit breaker, and validate every response.

## Not included
Deals/opportunities (the older generic `CRM_WEBHOOK_URL` opportunity push remains), contacts, scheduled bulk reconciliation, per-workspace credentials, Salesforce, and the Context Hub conversational assistant (use the MCP server with Claude for grounded questions in the meantime).
