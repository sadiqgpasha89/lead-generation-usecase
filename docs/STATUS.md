# Build status (2026-12-02 — Phase 6 Complete)

## Verified on this machine
| Check | Result |
|---|---|
| `npm run typecheck` (`tsc --noEmit`) | Pass |
| `npm run lint` (`eslint .`) | Pass |
| `npm run test` (`vitest run`) | 7 files, 95 tests passed |
| `npm run test:workflow` (`vitest run --config vitest.workflow.config.ts`) | 1 file, 2 durable workflow tests passed |
| `npm run secrets:scan` | Pass |
| `npm run db:verify-rls` | Pass (verified `kan_app` RLS across accounts, alerts, DLQ, and append-only audit logs) |
| `npm run build` (`next build`) | Pass |

**Not yet verified (external infra / later phases):** Vercel staging/production live deployment; managed PostgreSQL RLS run against external Neon/RDS instance; Anthropic adapter against live API; browser Playwright automation.

## Enterprise GTM brief (see `/PLAN.md`)
M1 Audiences and M2 Intent & Topics are implemented and tested (migration `0008`, 6 new integration tests, RLS on 4 new tables). MCP read-only server (M3) is implemented; OAuth, contact tools and write tools are not. Advanced search (M4) is implemented. Contact enrichment waterfall and data quality (M5) are implemented; workflow automation (M6) is implemented with internal actions only; the HubSpot company connector (M7a) is implemented but untested against a live portal; OIDC single sign-on, SCIM 2.0 user provisioning and retention automation (M8) are implemented and tested against fakes only, never a live identity provider; SAML is not implemented; the per-account context assistant (M7b) is implemented with offline-mode output only until a model key is configured.

## Acceptance criteria & capability coverage
| Area | Current State | Gaps vs Blueprint | Target Phase |
|---|---|---|---|
| A. Identity, Auth & Security | Better Auth email/password, 8 RBAC roles, invite links, single-use password reset with session revocation, `withTenant` + `kan_app` RLS on 28 tenant tables, global + workspace suppression, prompt injection detection/sanitization, append-only audit log | No MFA/SSO (deferred until enterprise IdP decision) | Phase 1 (Done) / Enterprise |
| L. Production Hardening & Ops | Health/ready endpoints, structured JSON logger with correlation ID propagation (`x-request-id`), operational alerts, dead-letter queue with replay/dismiss (`/app/operations`), `db:verify-rls` script, deployment/backup-restore/incident/privacy/testing runbooks, CI gates | Hosted Vercel/managed DB setup & restore drill await KAN cloud credentials | Phase 1 (Done) |
| B. Catalogue, Knowledge Base & ICP | Service offerings + versions, Knowledge Base with document chunking, hybrid RAG retrieval, access-level & expiry controls, and ICP profiles + versions with 8-dimension scoring config | — | Phase 3 (Done) |
| C. Discovery & Account Dossiers | Discovery Hub (`/app/discovery`) with NL-to-filter AI helper, `AccountDiscoveryProvider` / `AccountResearchProvider` / `ContactEnrichmentProvider` / `ContactVerificationProvider` / `SignalProvider` interfaces, provider cost/health preview, deterministic dedupe, partial provider failure resilience, saved searches, and Dossier separating verified facts from AI hypotheses | Live external data vendor credentials (`DATA_PROVIDER_URL`) await KAN vendor contract | Phase 2 (Done) |
| D. Buying Signals | Manual signal entry + `signalAgent` from provider/demo evidence, 6-state review workflow, expiry maintenance, freshness decay | Live external news/signal feed credentials await vendor contract | Phase 2 (Done) |
| E. Explainable Scoring | Deterministic `score-v1` + 8-dimension `score-v2` (ICP fit, service fit, signal strength, freshness, persona fit, engagement, data confidence, readiness), configurable thresholds, missing-data penalties, score delta traces, and auditable manual overrides | — | Phase 2 (Done) |
| F. Contacts & Buying Committee | Contacts CRUD, verification statuses, eligibility basis records, PII masking, GDPR erasure, 7-role Buying Committee map with coverage % and research gap prompts | Live contact enrichment vendor awaits KAN contract | Phase 2 (Done) |
| G. Campaigns, Journeys & Outreach | Single-channel email sequence campaigns, AI Campaign Strategy Planner, structured Journey Builder (`/app/journeys`) with test-mode simulator, Content Calendar (`/app/content/calendar`), A/B experiments, deterministic content QA, hash-bound approvals, `mock` + `resend`/`http_smtp` email adapter behind strict production gate, kill switch | Real sending awaits verified sending domain & production launch sign-off | Phase 3 (Done) |
| H. Inbound, Replies & Engagement Inbox | Mock + multi-provider email webhooks, deterministic opt-out/complaint detection, 13-label `replyAgent`, public Inbound Forms (`/inbound/[slug]` + `/app/inbound`), disclosed KB-grounded Qualification Chatbot with handoff & privacy deletion, and Unified Engagement Inbox (`/app/inbox`) with SLAs & escalation | — | Phase 4 (Done) |
| I. Sales Pipeline & CRM | Kanban + Table pipeline (`/app/sales/pipeline`), stage transition history, tasks, notes, Sales Copilot (meeting prep/discovery/proposal outline), `CRMProvider` (demo + HTTP webhook) & `CalendarProvider` (no fabricated availability) | Live external CRM/Calendar credentials await vendor selection | Phase 4 (Done) |
| J. Analytics & Attribution | Funnel conversion rates, idempotent `attribution_touches` sync, First-Touch / Last-Touch / Linear multi-touch attribution models (`/app/analytics`), data-completeness coverage & observed-vs-estimated disclosures, A/B experiment summary, AI spend, and baseline Agent Evaluations (`/api/v1/agents/evaluations`) | Channel/provider spend & ROI remain disclosed as unavailable until external billing feeds are connected | Phase 5 (Done) |
| K. Advanced Growth Intelligence | Competitor profiles with verification freshness (`/app/market-intelligence`), Webinars & Executive Events with auto-linked registration forms, SEO & Editorial Content Planning, Account-Based Marketing (ABM) Tier 1–3 lists with buying committee coverage (`/app/abm`), Weighted Pipeline Forecast with explicit data-coverage disclosures, and `WebAnalyticsProvider` / `AdsProvider` typed contracts | Live web analytics & ads billing credentials await vendor selection | Phase 6 (Done) |

## Decisions still requiring business sign-off before live launch
Service lines and substantiable proof points; target markets and lawful basis per jurisdiction; selected CRM, email provider, sending domain (SPF/DKIM/DMARC), licensed company/contact data vendor, calendar provider, identity provider (SSO/MFA), LLM vendor/budget, retention periods, and named launch approver.
