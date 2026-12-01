# Build status (2026-12-02 — Phase 1 Production Foundations)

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

## Acceptance criteria & capability coverage
| Area | Current State | Gaps vs Blueprint | Target Phase |
|---|---|---|---|
| A. Identity, Auth & Security | Better Auth email/password, 8 RBAC roles, invite links, single-use password reset with session revocation, `withTenant` + `kan_app` RLS on 28 tenant tables, global + workspace suppression, prompt injection detection/sanitization, append-only audit log | No MFA/SSO (deferred until enterprise IdP decision) | Phase 1 (Done) / Enterprise |
| L. Production Hardening & Ops | Health/ready endpoints, structured JSON logger with correlation ID propagation (`x-request-id`), operational alerts, dead-letter queue with replay/dismiss (`/app/operations`), `db:verify-rls` script, deployment/backup-restore/incident/privacy/testing runbooks, CI gates | Hosted Vercel/managed DB setup & restore drill await KAN cloud credentials | Phase 1 (Done) |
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

## Decisions still requiring business sign-off before live launch
Service lines and substantiable proof points; target markets and lawful basis per jurisdiction; selected CRM, email provider, sending domain (SPF/DKIM/DMARC), licensed company/contact data vendor, calendar provider, identity provider (SSO/MFA), LLM vendor/budget, retention periods, and named launch approver.
