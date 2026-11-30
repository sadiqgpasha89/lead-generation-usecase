# Build status (2026-11-30)

## Verified on this machine
| Check | Result |
|---|---|
| `tsc --noEmit`, `eslint` | Pass |
| Unit and integration tests | 87 passed |
| Durable workflow tests (real Workflow runtime, local world) | 2 passed |
| Secret scan | Pass |
| `next build` | Pass, including a build with no secrets |
| Smoke test against `next start` | 7/7 |
| `npm audit` | 0 critical, 0 high (after a `zod` override), 22 moderate in dependencies, not triaged |
| Browser walkthrough | Sign-in, every dashboard route, approve, activate, durable research and outreach, simulated reply to sales handoff, 375 px layout on Overview and Accounts |

**Not verified:** Vercel or any hosted database; the Anthropic adapter against the live API; browser end-to-end
automation; load, penetration or formal accessibility testing; backup restore; the CI workflow (never run on GitHub).

## Acceptance criteria coverage
| Area | State | Gaps |
|---|---|---|
| A Identity and roles | Done, tested | No MFA, password reset or SSO; invitations are shared by link |
| B Catalogue and ICP | Done | Single forms instead of a multi-step wizard; no preview count from a live provider |
| C Accounts and contacts | Done, partly tested | CSV and fictional directory only; import runs in the request (2,000 row cap), not as a job |
| D Signals | Done, tested through scoring | Manual and demo sources only |
| E Scoring | Done, tested | Weights are per ICP |
| F Campaign and content | Done, tested | Email only; one draft per generation; no landing page, blog or webinar content |
| G Outreach and suppression | Done, tested | Mock provider only; provider rate limit is a fixed 60 per minute |
| H Replies and handoff | Done, tested | No CRM matching; webhook route exists for the mock provider only |
| I Agent control | Done | 5 agents (research, signals, content, reply, sales). Marketing strategy, ICP assistant, qualification, campaign strategy and analytics agents are not built; discovery and contact enrichment are deterministic provider calls; content QA is rules only |
| J Analytics | Partial | Aggregated in application code (pilot scale); cost per lead and ROI shown as unavailable |
| K Production release | **Not met** | Not deployed; no alerting; no restore drill; no sign-offs |

## Other limitations
- Tenant isolation (RLS) is tested on embedded PGlite, not on the target managed database.
- Circuit breaker state is per server instance. Rate limiting is database backed.
- LLM budget is a daily organization cap from one environment variable.
- Global search covers accounts only. No account notes or tasks. No service-line restrictions per user.
- Detail pages for contacts' personal data are masked by role; free-text reasons in the audit log are not scanned beyond redaction rules.
- Demo sequence "days" last 60 seconds. Seeded follow-ups send when you press "Process due messages" or the cron runs.
- Seeded signals and scores are relative to the seeding date; reseed before a presentation.

## Decisions needed from KAN
Service lines, claims and proof points; markets and lawful basis per market; CRM; email provider and sending domain;
licensed company and contact data; calendar; identity provider; LLM vendor, budget and data-processing terms;
retention periods; named owners and launch approver.

## Spec files that were referenced but absent
product-requirements, workflows, api-contracts, domain-model, project-structure, integrations, testing-qa,
implementation-roadmap, openapi.yaml, `prompts/`, `seed-data/`, source-notes. `.env.example` was recreated.
