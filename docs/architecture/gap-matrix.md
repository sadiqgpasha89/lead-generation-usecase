# Architecture Gap Matrix & Dependency Map (Phase 0)

## 1. Existing Module Inventory
- **Database (`src/db/`):** `schema.ts` (33 tables covering auth, orgs, catalogue, ICP, accounts, contacts, signals, scores, campaigns, content, approvals, outreach, webhooks, replies, suppressions, opportunities, meetings, agent runs, integrations, saved views, audit logs), `client.ts` (PGlite local / postgres-js hosted), `tenant.ts` (`withTenant` transaction-local RLS under `kan_app`).
- **Governance (`src/modules/governance/`):** `permissions.ts` (8 roles, 29 permissions), `eligibility.ts` (`policy-v1` deterministic dispatch checks), `suppression.ts`, `kill-switch.ts`.
- **Intelligence (`src/modules/accounts/`, `contacts/`, `signals/`, `scoring/`, `icp/`, `catalogue/`):** normalization/dedupe, `demo-directory.ts` provider, `score-v1` deterministic 6-dimension scorer, manual + agent signal ingestion.
- **Outreach & Sales (`src/modules/campaigns/`, `content/`, `outreach/`, `replies/`, `sales/`):** hash-bound approvals, deterministic content QA (`qa.ts`), mock email sender, HMAC webhook verification, sales handoff + stage transitions.
- **Agents & Workflows (`src/modules/agents/`, `src/workflows/`):** 5 schema-validated agents (`A04` research, `A06` signals, `A09` content, `A12` reply, `A13` sales) + Vercel Workflow SDK 5 durable steps (`research`, `discovery`, `content`, `classify`, `handoff`, `outreach`).
- **API & UI (`src/server/api.ts`, `src/app/`):** Single catch-all `/api/v1/[...path]`, Better Auth `/api/auth/[...all]`, health/ready/cron/unsubscribe/mock-email-webhook routes, 25+ App Router pages.

## 2. Dependency Map Across Phases
```
Phase 1 (Foundations: Env/Security/RLS/Observability/Dead-Letter/E2E)
  │
  ├──▶ Phase 2 (Provider Interfaces + Discovery Hub + Dossiers + Buying Committee + 8-dim Scoring)
  │      │
  │      ├──▶ Phase 3 (KB RAG + Campaign Planner + Journey Builder + A/B + Email Adapter + Inbox Base)
  │      │      │
  │      │      └──▶ Phase 4 (Inbound Forms & Chatbot + Unified Inbox + Sales Pipeline/Copilot + CRM/Calendar)
  │      │             │
  │      │             └──▶ Phase 5 (Attribution Touches + Multi-Touch + Experiment/Cost Analytics)
  │      │                    │
  │      │                    └──▶ Phase 6 (Competitor Intel + SEO/Webinars + ABM + Ads/Forecasting)
```

## 3. Schema / API / UI / Test Change Plan
| Phase | Schema Additions | API Additions | UI Pages / Components | Tests |
|---|---|---|---|---|
| **1** | `operational_alerts`, `dead_letter_jobs`, `password_reset_tokens` / suppression scope (`global` vs `tenant`) | Correlation ID headers, `/api/v1/alerts`, `/api/v1/dead-letters/:id/replay`, password reset & security endpoints | Security/Operations alerts panel, dead-letter retry UI, forgot/reset password pages | Security negative tests, global suppression tests, Playwright E2E harness, managed-PG RLS script |
| **2** | `discovery_searches`, `discovery_runs`, `buying_committee_roles`, `score_overrides`, `score_configs` (8 dims + thresholds), `signal_history` | `/api/v1/discovery/*`, `/api/v1/accounts/:id/committee`, `/api/v1/scores/config`, `/api/v1/scores/:id/override` | `/app/discovery`, upgraded `/app/accounts/[id]` (facts vs hypotheses + buying committee), upgraded `/app/leads` & `/app/icp` | Discovery dedupe, 8-dim scoring & overrides, committee gap detection, provider failure partial-results tests |
| **3** | `knowledge_chunks`, `campaign_journeys`, `journey_enrollments`, `campaign_experiments` | `/api/v1/knowledge/search`, `/api/v1/journeys/*`, `/api/v1/experiments/*`, `/api/webhooks/email/[provider]` | `/app/journeys`, `/app/content/calendar`, upgraded `/app/knowledge-base` & `/app/campaigns/new` | RAG grounding & unsupported-claim blocking, journey state transitions, A/B split, real-provider safety gate |
| **4** | `inbound_forms`, `inbound_submissions`, `chat_sessions`, `chat_messages`, `inbox_threads`, `opportunity_tasks`, `opportunity_notes`, `opportunity_stage_history` | `/api/public/inbound/*`, `/api/public/chat/*`, `/api/v1/inbox/*`, `/api/v1/opportunities/:id/tasks|notes|copilot`, `/api/v1/crm/*` | `/inbound/[slug]`, `/app/inbox`, upgraded `/app/sales/pipeline` (Kanban) & `/app/sales/opportunities/[id]` | Inbound dedupe/routing, chatbot refusal/handoff, inbox SLA/escalation, CRM sync idempotency |
| **5** | `attribution_touches`, `agent_evaluations` | `/api/v1/analytics/attribution`, `/api/v1/agents/evaluations` | Upgraded `/app/analytics` (multi-touch, experiments, completeness, cost/ROI disclosures) | Idempotent touch capture, first/last/linear attribution math, completeness boundary tests |
| **6** | `competitor_profiles`, `competitor_signals`, `webinar_events`, `abm_lists`, `abm_list_accounts` | `/api/v1/competitors/*`, `/api/v1/events/*`, `/api/v1/abm/*` | Upgraded `/app/market-intelligence`, `/app/events`, `/app/abm` | Tenant isolation on new tables, ABM rollup accuracy, forecasting disclosure tests |

## 4. Implementation Risks & Mitigations
1. **PGlite vs Managed Postgres SQL parity:** Keep migrations standard PostgreSQL SQL; maintain RLS policies in incremental Drizzle migrations (`kan_app` grants + policies for every new tenant table).
2. **Vercel Workflow SDK (`use step` / `use workflow`) build constraints:** Ensure workflow files only import step-safe modules and keep business state in PostgreSQL. Run `npm run test:workflow` and `npm run build` on every phase.
3. **Live outbound accident risk:** Never allow non-simulated email dispatch unless `APP_ENV === "production"`, `OUTBOUND_ENABLED === true`, `providerAllowed` is true, and valid hash-bound approval + suppression checks pass.
4. **AI fabrication / prompt injection:** Keep all external content inside `<untrusted_data>` tags, enforce Zod output schemas, verify cited evidence/claim IDs deterministically, and keep scoring/eligibility 100% deterministic.
