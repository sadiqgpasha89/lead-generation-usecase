# Plan: Enterprise GTM Intelligence brief → existing KAN Growth Engine

Source brief: `enterprise_gtm_lead_generation_claude_build_prompt.md`. Decision: **evolve the existing application** (Next.js 16, Drizzle/Postgres with RLS, Better Auth, Vercel Workflow) rather than rewrite it. Baseline before this work: typecheck, lint, 113 tests, workflow tests and build all green.

## Gap analysis (brief → existing → work)

| Brief module | Existing | Status after M1/M2 | Remaining work |
|---|---|---|---|
| Tenancy, RBAC, audit, RLS | 8 roles, RLS on all tenant tables, append-only audit | Reused; `audience:write`, `intent:write` added | SAML, SCIM groups, MFA, ABAC/field-level policy |
| ICP Studio + explainable score | ICP versions, 8-dimension `score-v2` | Reused | Lookalikes, historical backtest of weights |
| Company / People search | Accounts and contacts with filters, saved views, cursor paging | **Done (M4)** | **M4 done**; export and facets done in M10. Remaining: fuzzy ranking |
| Buying groups | 7-role buying committee with coverage | Reused | Role-fit evidence, next-stakeholder suggestion |
| **Audiences / lists** | Only campaign-scoped lists and ABM lists | **M1 done**: static + dynamic account audiences, refresh diff, versions, guardrail, export, audit | Contact-level audiences (needs suppression-aware export), scheduled refresh, computed columns, sharing, CRM sync |
| **Intent & topics** | None | **M2 done**: topic taxonomy, sourced observations, dedupe, trend, topic account list, use as dynamic-audience criterion | Topic hierarchy/synonym rules, provider adapter (needs licensed provider), alerts on spikes, first-party site collector |
| Signals / triggers | 9 signal types, review workflow, expiry | Reused | Taxonomy expansion (risk/negative events), source ranking, alert thresholds |
| Market / competitor intel | Competitor profiles, events, SEO plan | Reused | Watchlists, news ingestion (needs licensed feed), cited report generator, TAM workspace |
| Context Hub / graph | Source records + facts per account/contact | Partial | Entity resolution review queue beyond dedupe, relationship graph, field-level lineage UI |
| Enrichment & data quality | Provider interfaces, dedupe | Partial | Provider waterfall with spend limits, quality dashboard, survivorship rules |
| Workflows | Durable outreach/research workflows, approvals | Partial | No-code builder, triggers on intent/signal, dry-run |
| AI assistant & agents | 5 bounded agents, RAG over knowledge base | Partial | Cross-account questions, live-model verification |
| MCP server | None | **M3 done (read-only)** | OAuth for per-user login, contact tools, staged write tools |
| Connector framework | CRM/email/LLM adapters | Partial | OAuth + field mapping, sync cursors, Salesforce/HubSpot |
| Enterprise admin | Policies, audit, users | Partial | Data residency, SAML, retention for accounts/contacts |

## Milestones

- [x] M0 Audit and baseline (this file)
- [x] M1 Audiences: migration `0008`, service, API (`/api/v1/audiences/*`), pages (`/app/audiences`), tests
- [x] M2 Intent topics: service, API (`/api/v1/intent/*`, `/api/v1/accounts/:id/intent`), page (`/app/intent`), tests
- [x] M3 MCP read-only server: 9 tools, hashed service-account keys, per-call audit (see `AI_AND_MCP.md`); OAuth and write tools deferred
- [x] M4 Search upgrade: nested AND/OR/NOT filters, signal/intent/audience conditions, people search with title synonyms, shareable URLs and saved views (see `docs/search.md`)
- [x] M5 Contact enrichment waterfall (ordered providers, budget, breaker, replay-safe attempts, conservative merge) and data-quality dashboard (see `docs/enrichment.md`)
- [x] M6 Workflow automation on signal/intent triggers: versions, dry run, rollback, pause, rate limits, dead-letter and retry, internal actions only (see `docs/workflows.md`); more triggers and external actions deferred
- [x] M7a HubSpot company connector (preview-then-apply sync, owned-property policy, lifecycle protection, signed webhook, MCP `get_crm_context`; see `docs/hubspot.md`). Not yet run against a live portal.
- [x] M7b Context assistant: grounded, cited Q&A per account with deterministic evidence retrieval and code-enforced grounding (see `docs/assistant.md`); cross-account questions and committee/contact data deferred
- [x] M8 OIDC single sign-on with DNS-verified domains and enforcement, SCIM 2.0 user provisioning, retention policies with preview, legal hold and audited runs (see `docs/identity.md`, `docs/retention.md`). Not verified against a live identity provider; SAML, groups, MFA and data residency deferred
- [x] M9 Per-organization enrichment spend limits (per run and per day) and opt-in scheduled re-verification of stale contacts (see `docs/enrichment.md`)
- [x] M10 Search export (companies; people with permission, reason, suppression exclusion and audit) and result facets (see `docs/search.md`)
- [x] M11 Workflow triggers for account status changes and contact coverage gaps (see `docs/workflows.md`)
- [x] M12 Firmographic enrichment waterfall: fills only empty company fields, with provenance, budget and replay safety (see `docs/enrichment.md`)
- [x] M13 Two-factor authentication (TOTP, backup codes), organization policy and administrator reset (see `docs/mfa.md`)
- [x] M14 Free-text company search with deterministic relevance ranking (see `docs/search.md`)
- [x] M15 Workflow actions that need human approval (`change_status`), bound to account state, audited (see `docs/workflows.md`)
- [x] M16 Workflow action: send account to HubSpot after approval (see `docs/workflows.md`)
- [x] M17 Multi-account assistant over an audience or 2–8 accounts, same grounding rules (see `docs/assistant.md`)
- [x] M18 Per-organization session lifetime, idle timeout and password rules (see `docs/auth-policy.md`)
- [x] M19 Data-subject request workflow: access and erasure with deadlines, legal-hold aware (see `docs/privacy-requests.md`)
- [x] M20 Security events timeline: sign-in events plus security audit actions, filters, CSV export (see `docs/security-events.md`)
- [x] M21 Security alert webhooks: signed, minimal, retried, rule-based (see `docs/security-alerts.md`)
- [x] M22 Security alert emails to owners and administrators via the mock-by-default email adapter (see `docs/security-alerts.md`)
- [x] M23 Personal alert email preferences: members mute rules for themselves (see `docs/security-alerts.md`)

## Production data policy

- No data is invented. Intent rows require a source type, source name and observation time; future-dated rows are rejected.
- Demo data exists only through `npm run demo` / `db:seed` and is flagged `settings.demo`. A production workspace is created with `npm run bootstrap` and starts empty; data enters through CSV import, discovery with a licensed provider, or the API.
- Not claimed: any live third-party provider, deployment or legal compliance. See `docs/STATUS.md`.