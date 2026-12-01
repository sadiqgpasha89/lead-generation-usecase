# KAN Growth Engine — Phased Execution Roadmap

Reconciled from `lead-generation-improvement-plan.md` against the existing Next.js 16 + Drizzle + PostgreSQL/PGlite + Vercel Workflow SDK 5 codebase.

## Vertical Target Workflow ("KAN Analytics Opportunity Finder")
1. Configure ICP & Service Line -> 2. Discover companies (configured provider or clearly marked demo provider) -> 3. Import & enrich accounts -> 4. Detect/attach cited signals -> 5. Generate account dossier & opportunity hypothesis -> 6. Score & qualify with transparent dimensions -> 7. Map buying committee & verified contacts -> 8. Plan campaign, generate KB-grounded content, run QA/policy checks -> 9. Human approval & safe test send -> 10. Receive/classify reply -> 11. Triage in Engagement Inbox & hand off to Sales/CRM -> 12. Advance Opportunity & track attribution/analytics.

---

## Phase 0 — Repository Audit and Planning Baseline
- **Scope:** Reconcile blueprint against codebase, verify baseline (`npm run verify`), establish `docs/` structure, fix stale doc references, produce gap matrix and dependency map.
- **Exit Gate:** Baseline tests/build verified; gap matrix and roadmap committed and merged to `main`.

## Phase 1 — Production Foundations (P0)
- **Scope:**
  - Environment & deployment hardening (`APP_ENV` validation, strict production demo/mock guards, staging/prod runbooks, backup/restore verification runbook & script, incident response & release checklist).
  - Security & governance: password reset & session security hardening, global + tenant-scoped suppression improvements, correlation IDs (`x-request-id` / trace context) propagated through API, workflows, agents, and audit logs, dead-letter/failed-run recovery & operational alerts table/endpoint.
  - CI/CD & quality gates: enhanced GitHub Actions CI, Playwright E2E setup & critical-path smoke tests, negative cross-tenant RLS verification script for managed Postgres.
- **Exit Gate:** `npm run verify` + E2E tests pass; security/RLS/suppression/kill-switch gates verified; deployment/restore/incident runbooks complete.

## Phase 2 — Real Discovery, Enrichment, Signals, Scoring (P0)
- **Scope:**
  - Provider abstraction (`AccountDiscoveryProvider`, `AccountResearchProvider`, `ContactEnrichmentProvider`, `ContactVerificationProvider`, `SignalProvider`) with connection health, capability metadata, quota/cost preview, and safe fallback/mock separation.
  - Discovery Hub UI (`/app/discovery`): structured filter + natural-language-to-filter AI helper (editable before run), search preview, deterministic deduplication, durable background discovery runs with progress/cancellation/retries, saved & scheduled searches.
  - Account Dossier upgrade (`/app/accounts/[id]`): verified facts vs AI hypotheses clearly separated with clickable evidence citations, freshness, missing info, risks, and buying committee map (Economic Buyer, Technical Buyer, Business Owner, Champion, Influencer, Procurement/Legal, Operational Stakeholder + gap recommendations).
  - Buying-Signal Engine upgrade: provenance, decay/freshness transparency, duplicate detection, confirm/dismiss/override audit history.
  - Explainable Scoring Engine (`score-v2`): configurable 8-dimension weights summing to 100%, configurable threshold bands (research, nurture, MQL, sales-ready), missing-data penalties, score history/deltas, and auditable manual overrides.
- **Exit Gate:** User can discover, enrich, inspect cited dossiers, map buying committees, score with 8 transparent dimensions, and qualify accounts end-to-end.

## Phase 3 — Campaign and Outreach Engine (P1)
- **Scope:**
  - Content Knowledge Base & RAG (`/app/knowledge-base`): document upload/import (TXT/MD/JSON), chunking & hybrid keyword retrieval with source citations, version/expiry/permission controls, and unsupported-claim grounding checks.
  - Campaign Planner & Journey Builder (`/app/campaigns`, `/app/campaigns/new`, `/app/journeys`): AI-assisted strategy & audience preview (count, exclusions, data quality, estimated cost), structured visual sequence/journey builder (triggers, conditions, delays, email steps, human approvals, exit/suppression stops) with pause/resume/test mode.
  - A/B variants, Content Calendar (`/app/content/calendar`), and `EmailProvider` real adapter contract (e.g., Resend/SMTP HTTP adapter gated strictly behind `APP_ENV=production && OUTBOUND_ENABLED=true` + verified domain + approval hash).
  - Unified Engagement Inbox foundations & webhook processing improvements (replay protection, event dedupe, classification labels including pricing/security escalation).
- **Exit Gate:** End-to-end campaign planning, KB-grounded generation, policy/approval gates, safe test sending, and inbox reply classification work with zero unauthorized sends possible.

## Phase 4 — Inbound and Sales Workflows (P1)
- **Scope:**
  - Inbound Lead Engine (`/inbound` or public embeddable API/form + `/app/inbound`): lead capture forms, webinar/event registration, consent tracking, deduplication, deterministic scoring, routing by service/region/owner.
  - Knowledge-grounded Qualification Chatbot: identifies as AI, asks configurable qualification questions, cites approved KB only, hands off on request/uncertainty, respects retention/deletion policy.
  - Unified Engagement Inbox (`/app/inbox`): single workspace for email replies, inbound forms, chat transcripts, SLAs, assignment, escalation, one-click suppression/unsubscribe with confirmation & audit.
  - Opportunity & Sales Pipeline (`/app/sales/pipeline`, `/app/sales/opportunities/[id]`): Kanban + table views, full configurable lifecycle (`Target` -> `Won/Lost/On Hold`), stage history, tasks, notes, Sales Copilot (meeting prep, discovery questions, proposal outline), acceptance/rejection feedback loop.
  - `CRMProvider` & `CalendarProvider` interfaces + demo/webhook-backed reference adapters (no fabricated calendar availability).
- **Exit Gate:** Both inbound and outbound engagement qualify leads, triage in Engagement Inbox, and manage opportunities through CRM/Sales Pipeline.

## Phase 5 — Analytics and Attribution (P1/P2)
- **Scope:**
  - Attribution event capture (`attribution_touches` table): `Signal -> Account -> Contact -> Campaign -> Engagement -> Meeting -> Opportunity -> Revenue`.
  - First-touch, last-touch, and linear multi-touch attribution models with explicit data-completeness & coverage disclosures (never fabricate ROI when inputs are missing).
  - Marketing Analytics dashboard upgrade (`/app/analytics`): funnel conversion rates (Lead -> MQL -> SQL -> Opportunity -> Win), A/B experiment results with statistical caution, AI/provider cost & usage tracking, agent evaluation quality metrics, observed vs estimated separation.
- **Exit Gate:** Core funnel, attribution, experiment, and cost metrics have documented definitions, idempotent event capture, and completeness disclosures.

## Phase 6 — Advanced Marketing Intelligence (P2/P3)
- **Scope:**
  - Market & Competitor Intelligence (`/app/market-intelligence`): permitted public-source competitor profiles, battlecards, evidence & freshness tracking.
  - SEO / Content Strategy & Editorial Calendar integration.
  - Webinar / Event workflows & registration tracking.
  - Account-Based Marketing (ABM): target account lists, tiers (Tier 1/2/3), buying committee coverage % and account engagement rollups.
  - `WebAnalyticsProvider` / `AdsProvider` adapter contracts and predictive budget/pipeline forecasting (explicitly marked model-derived with confidence intervals).
- **Exit Gate:** Every advanced module enforces tenant isolation, compliance gates, evidence grounding, and passes full verification.
