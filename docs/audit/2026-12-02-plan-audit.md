# Audit of the build against `lead-generation-improvement-plan.md` (2026-12-02)

## Scope and method
- Local folder already equalled `origin/main` (`6749239`, Phases 0 to 6 merged); there was nothing newer to pull.
- Baseline before changes: typecheck, lint, 113 unit/integration tests and 2 workflow tests passed.
- Reviewed by reading code: every API route and its authorization, auth and password reset, inbound forms and chatbot, discovery, scoring (v1, v2, overrides), journeys and experiments, email providers, webhooks, outreach dispatch, inbox, dead-letter queue, CRM adapter, forecast and attribution (partly), maintenance. RLS coverage was checked by querying the migrated database.
- **Not reviewed line by line:** most UI components (accessibility), ABM/competitor/SEO pages, the knowledge-base chunking internals, attribution math beyond the sync, agent evaluation code. Treat those as unaudited.

## Bugs found and fixed
| # | Severity | Problem | Fix | Regression test |
|---|---|---|---|---|
| 1 | Critical | `POST /api/password-reset/request` returned the reset token in its response whenever `APP_ENV` was `local` or `test` (the default). Anyone who could reach the app could take over any account, including the owner. A deployment that forgot `APP_ENV` was exposed too. | The response never contains a token. Locally the link is printed to the server console only. Administrators issue one-time links (`Settings, Users, Reset link`). Newer links void older ones; using one voids the rest. | `phase1-foundations` |
| 2 | High | "Global" suppression was writable by any workspace admin and readable by any user, but it applies to every tenant: one tenant could block another's recipients and read their reasons. | Writing and listing require a platform operator (`PLATFORM_ADMIN_EMAILS`, owner role). Others see only a count. | `phase1-foundations` |
| 3 | High | Authenticated `inbound/submissions` had no permission check, so any role (even auditor) could create leads. | Requires `campaign:write`. | `audit-fixes` |
| 4 | High | Public inbound form accepted any service UUID (foreign keys bypass row security, so another tenant's id was accepted), accepted a typed company domain (an anonymous visitor could attach a contact to someone else's account), and stored the unconfirmed email as `provider_reported`. | Service and form ownership checked; company comes from the business email; contacts are `unverified`; the form's market now applies (the schema default had made it unreachable); answers capped. | `audit-fixes` |
| 5 | High | Discovery import with an empty selection imported every result. | Empty selection rejected at API and service; only finished runs can be imported. | `audit-fixes` |
| 6 | High | Discovery ran inside the HTTP request, and "cancel" could never take effect (plan: durable workflow with progress and cancellation). | Runs are queued and executed by a durable workflow step. A cancelled run is never overwritten. The UI polls. | `audit-fixes`, `durable.workflow` |
| 7 | High | The UI called two GET-only endpoints with POST (knowledge-base search, discovery run refresh), so both failed. | `apiGet` helper; both callers fixed. Verified in the browser. | browser check |
| 8 | High | Chat transcripts had a retention date that nothing enforced. | Scheduled maintenance purges expired sessions and their messages. | `audit-fixes` |
| 9 | Medium | Query translation and campaign planning called the model outside the tracked runtime: no budget check, no cost record, and any read-only role could spend. | Both run as tracked runs; translation needs `agent:run`. | `audit-fixes` |
| 10 | Medium | The inbox list wrote to the database on every read (even for auditors), and thread status never followed later replies or reviews. | Threads are written when a reply is created, classified or reviewed; triage by a person is preserved; reads are pure; maintenance backfills. Assignee membership is checked. | `audit-fixes` |
| 11 | Medium | A manual score override was applied by editing the computed snapshot and silently disappeared on the next recompute. | Override persists until released; the computed score is kept; release recomputes. Migration `0008`. | `audit-fixes` |
| 12 | Medium | A/B experiments did nothing: variants were never sent, and sends/replies counters were never updated (always 0). Variant content was not part of the approval. | Variants are in the approved hash; recipients are split deterministically at activation; results are counted from real sends and replies with a small-sample caution; only draft campaigns can add one; concluding does not void approval. | `audit-fixes` |
| 13 | Medium | Journeys could be saved as "live" and "activated" though no executor exists, and graphs with loops, orphans or dead ends were accepted. | Live mode refused; graph validation added. | `audit-fixes`, `phase3` |
| 14 | Medium | One invalid address (a permanent rejection) counted toward the circuit breaker, so a few bad recipients could block all sending. | Permanent rejections no longer count. | `audit-fixes` |
| 15 | Medium | After an uncertain delivery, providers that cannot look up or de-duplicate were re-sent automatically. | New `idempotentRetry` flag. Without it the message goes to a person (dead-letter queue). | `audit-fixes` |
| 16 | Medium | Real Resend webhooks could not be accepted (different signature scheme and payload), so bounces and complaints would never arrive. | Svix signature verification and event mapping; tenant taken from our own message record. **Written to the published scheme; not exercised against live Resend.** | `audit-fixes` (signature only) |
| 17 | Low | Replaying a dead-letter job marked it replayed even when the replay failed; resolving an alert overwrote the acknowledger; several query parameters reached SQL unvalidated (invalid ids caused 500). | Replay reverts on failure; acknowledger preserved; params validated. | partly |

## Plan versus implementation (after fixes)
| Plan area | State |
|---|---|
| 5 Production hardening | CI, health, alerts, dead-letter queue, RLS script present. **Not done:** hosted deployment, RLS on a managed database, backup restore drill, external alerting/metrics, load tests, browser E2E suite, MFA/SSO |
| 6 Discovery hub | Done on a fictional provider and a generic HTTP provider hook; durable and cancellable. No real vendor has been tested |
| 7-8 Dossier, signals | Implemented; evidence and freshness present |
| 9 Scoring | Done; overrides now persistent |
| 10 Contacts, committee | Implemented; no live enrichment vendor |
| 11 Pipeline | Implemented; CRM adapter generic HTTP, untested against a real CRM |
| 12 Campaigns, journeys | Campaigns, approvals, A/B now real. Journeys are **simulation only** (no live executor) |
| 13 Knowledge base | Hybrid retrieval over text assets; document upload and extraction not audited |
| 14 Inbound, chatbot | Forms done. **Chatbot is staff-only: there is no public visitor chat endpoint** (plan section 14) |
| 15 Inbox | Implemented; now event-driven |
| 16 Agents | Typed, schema-validated agents beyond the original five (discovery filter, campaign planner, others); baseline evaluations only |
| 17 Providers | Interfaces exist; Resend and generic HTTP adapters unverified live; calendar "connected" mode returns no slots |
| 18 Analytics | Present; experiment results now real |
| Transactional email | None. Password reset and invitations rely on an administrator sharing a link |

## How this was verified
`npm run verify` (typecheck, lint, 127 tests, 3 workflow tests, secret scan, RLS script, build) passed. A production build was started on a scratch database and every dashboard route was fetched as owner, marketer and auditor (no server errors; permission redirects as expected). In the browser: discovery run and import, knowledge-base search, administrator reset link. Nothing was deployed.
