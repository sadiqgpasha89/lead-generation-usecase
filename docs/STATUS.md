# Build status (2026-12-02 — Phase 0 Baseline)

## Verified on this machine
| Check | Result |
|---|---|
| `npm run typecheck` (`tsc --noEmit`) | Pass |
| `npm run lint` (`eslint .`) | Pass |
| `npm run test` (`vitest run`) | 5 files, 87 tests passed |
| `npm run test:workflow` (`vitest run --config vitest.workflow.config.ts`) | 1 file, 2 durable workflow tests passed |
| `npm run secrets:scan` | Pass (179 files scanned) |
| `npm run build` (`next build`) | Pass (32 steps, 6 workflows compiled) |

**Not yet verified (targeted in Phase 1+):** Vercel staging/production deployment; managed PostgreSQL RLS verification; Anthropic adapter against live API; automated browser E2E suite; load, penetration, or accessibility tests; backup and restore drill; live CI execution on GitHub Actions.

## Acceptance criteria & capability coverage
| Area | Current State | Gaps vs Blueprint | Target Phase |
|---|---|---|---|
| A. Identity, Auth & Security | Better Auth email/password, 8 RBAC roles, invite links, `withTenant` + `kan_app` RLS on 26 tenant tables, audit log | No MFA/SSO, no password reset flow, no global suppression table/API, no correlation ID propagation across workflows, no formal E2E/security suite | Phase 1 |
| B. Catalogue, Knowledge Base & ICP | Service offerings + versions, draft knowledge assets, ICP profiles + versions | No document upload/chunking/hybrid RAG retrieval, no source-citation enforcement across all AI drafts, no natural-language ICP/discovery query conversion | Phase 2 / 3 |
| C. Discovery & Account Dossiers | Fictional `demo_directory` + CSV import (2,000 rows inline), basic `/app/accounts/[id]` dossier, `account_facts` & `account_sources` | No real/plug-in discovery provider adapter interface with search builder, saved/scheduled searches, discovery workflow progress, or hypothesis vs verified-fact separation UI | Phase 2 |
| D. Buying Signals | Manual signal entry + `signalAgent` from demo evidence, 6-state review workflow, expiry maintenance | No multi-source `SignalProvider` pipeline, no freshness/decay scoring transparency, no reviewer override history | Phase 2 |
| E. Explainable Scoring | Deterministic `score-v1` (6 weights summing to 100), score snapshots | Blueprint calls for 8 configurable dimensions (ICP fit, service fit, signal strength, freshness, persona relevance, engagement, data confidence, timing/readiness), score history/delta explanation, configurable threshold bands, manual override audit | Phase 2 |
| F. Contacts & Buying Committee | Contacts CRUD, verification statuses, eligibility basis records, PII masking, GDPR erasure | No `ContactEnrichmentProvider` / `ContactVerificationProvider` adapters, no buying committee role mapping (economic/technical/champion/etc.) & coverage gaps | Phase 2 |
| G. Campaigns, Journeys & Outreach | Single-channel email sequence campaigns, deterministic content QA, hash-bound approvals, `mock` email adapter, kill switch | No campaign planner/strategy wizard, no visual/structured journey builder (branching/triggers/exit conditions), no A/B variants or content calendar, no real email adapter (Resend/SMTP behind safety gate) | Phase 3 |
| H. Inbound, Replies & Engagement Inbox | Mock email webhook, deterministic opt-out/complaint detection, `replyAgent` classification, review flow | No inbound lead capture forms/public endpoint, no knowledge-grounded qualification chatbot, no unified Engagement Inbox (email + inbound + chat + events + SLAs + escalation) | Phase 3 / 4 |
| I. Sales Pipeline & CRM | Opportunities table/pipeline (`stageEnum`), stage transitions, value setting, sales brief handoff, meetings | No Kanban board, stage history log, opportunity tasks/notes, sales copilot (meeting prep/discovery/proposal outline), CRM adapter (`CRMProvider`), Calendar adapter (`CalendarProvider`) | Phase 4 |
| J. Analytics & Attribution | Pilot in-app aggregation, CSV export, funnel & metric definitions | No source/signal/campaign/multi-touch attribution touches table, no observed vs estimated disclosure, no experiment/A-B analytics, no cost/usage breakdown & data-completeness indicators | Phase 5 |
| K. Advanced Growth Intelligence | Basic `/app/market-intelligence` signal rollup | No competitor intelligence monitoring, SEO/content strategy planner, webinar/event workflows, ABM target lists/tiers, or budget/forecasting modules | Phase 6 |
| L. Production Hardening & Ops | Health/ready endpoints, structured JSON logger with redaction, circuit breaker, DB rate limiting, CI workflow | No staging/prod environment guardrails, no centralized correlation-ID tracing/alerting, no webhook replay/dead-letter handling, no backup/restore verification script/runbook, no Playwright E2E | Phase 1 |

## Decisions still requiring business sign-off before live launch
Service lines and substantiable proof points; target markets and lawful basis per jurisdiction; selected CRM, email provider, sending domain (SPF/DKIM/DMARC), licensed company/contact data vendor, calendar provider, identity provider (SSO/MFA), LLM vendor/budget, retention periods, and named launch approver.
