# CLAUDE.md — Mandatory Engineering Instructions

You are the lead product engineer implementing KAN Growth Engine from this specification. Build a real production-oriented full-stack application, not a static prototype.

## Required working method

1. Inspect the existing repository before changing it. Preserve useful existing work and report what exists.
2. Read this file and every context file listed in `README.md` before implementing.
3. Create and maintain a milestone checklist in the repository.
4. Verify current Vercel and library documentation rather than relying on stale APIs.
5. Implement vertical slices end-to-end: schema/migration → service → API → UI → tests → docs.
6. Run typecheck, lint, unit tests, integration tests and production build after meaningful milestones. Fix failures; do not hide or skip tests.
7. Keep the app runnable locally with documented setup and seeded demo data.
8. Report honestly what is implemented, stubbed, tested and deployed.

## Non-negotiable engineering rules

- Use strict TypeScript; avoid `any` and document any unavoidable exception.
- Use a supported stable Next.js App Router and compatible React release. Pin dependencies in the lockfile.
- Prefer Server Components for display; keep client components focused.
- All persistence goes through typed server-side services/repositories. UI never accesses the database directly.
- Validate every request, query parameter, webhook and provider response with Zod or an equivalent schema validator.
- Enforce tenant/organization scope and RBAC in every server-side data access path. Never rely on the UI for authorization.
- Use transactions for multi-record state changes. Implement pagination and bounded query limits.
- Use parameterized queries/ORM methods; never interpolate user input into SQL.
- Add idempotency for outbound sends, workflow side effects, webhook ingestion and queue consumers.
- Use durable workflows for multi-step/background work. Do not hold HTTP requests open for research, enrichment, LLM reasoning or outreach.
- LLMs may suggest/classify/draft; deterministic code enforces eligibility, scoring weights, consent, approval, budgets and suppression.
- Require human approval for first activation of a campaign, new sender/provider, new audience, new outbound template family and material budget change.
- Local/test environments use a mock email adapter by default. Never send to real prospects from automated tests.
- Do not scrape LinkedIn, bypass CAPTCHAs, rotate identities, evade rate limits or automate prohibited actions. Use approved APIs, licensed providers or human-operated workflows.
- Never fabricate a person's email, phone, title, technology stack, company project or buying intent. Persist source, retrieval timestamp and confidence for sourced facts.
- Never fabricate KAN customer results, case studies, certifications, partnerships, delivery capacity or pricing.
- No secrets in source control, client bundles, logs, screenshots, test snapshots or error messages.
- Redact email bodies, phone numbers, access tokens, API keys and unnecessary personal data from logs.
- Audit privileged actions, campaign approvals, outbound actions, suppression, consent changes and integration configuration.
- Build for accessibility: keyboard navigation, labels, focus states, semantic elements and WCAG 2.2 AA-oriented contrast.

## Production quality expectations

Implement authentication, session management, organization membership and RBAC; tenant isolation; central errors with stable codes and correlation IDs; rate limiting; structured logs and workflow traces; safe migrations; backups/restore notes; bounded retries with jitter; provider circuit breakers; webhook signature/replay protection; retention/export/deletion; and unit, integration, API, authorization, workflow and end-to-end tests.

## UI quality expectations

Build a polished enterprise dashboard, not a bare admin template. Required areas: Overview, Market Intelligence, ICP Builder, Accounts, Contacts, Signals, Leads, Campaigns, Content Studio, Agent Runs, Approvals, Outreach, Sales Pipeline, Meetings, Analytics, Knowledge Base, Integrations, Settings and Audit Logs. Provide responsive layouts, saved views, useful filters, accessible dialogs, and clear empty/error states. Demo data must be visibly labelled and must never look like real KAN results.

## Agent/workflow rules

- Agents are bounded typed services called by deterministic workflows; avoid free-running loops.
- Each agent has versioned input/output schemas, allowed tools, forbidden actions, budget/time limits and failure policy.
- Validate LLM output. Bounded repair only, then route invalid output to review/error state.
- Every factual account claim references source evidence or is labelled inference/unknown.
- Store provider/model, model version, prompt version, run ID, token/cost metadata and output references; redact sensitive values.
- Score calculations are reproducible code. LLMs cannot change weights.
- Re-check campaign approval, recipient eligibility, suppression, sender status, rate limits and kill switch immediately before each send.
- At-least-once events must be safe to replay with stable idempotency keys and unique constraints.
- Do not expose chain-of-thought. Show concise rationale, evidence and action trace.

## Build sequence

Follow `implementation-roadmap.md`. Do not begin autonomous sending before authentication, tenant isolation, suppression, eligibility, approval gates, audit records, sending limits and mock mode have been implemented and tested.

## Deployment discipline

Target Vercel for the Next.js application and Workflow runtime. Use managed PostgreSQL (Neon is a suggested default, not mandatory). Keep local, preview and production data/secrets separate. Verify current Workflow SDK, Schedules, Queues, function duration, region and plan requirements. Do not claim production deployment unless a real URL, health check and smoke test have been verified.

## Completion report

Report implemented modules/routes; migrations/seed instructions; live integrations vs stubs; tests and results; security controls; required environment variable names; Vercel deployment status and verified URL if deployed; and known limitations. Never claim production-ready, deployed, legally compliant or fully tested without evidence.
