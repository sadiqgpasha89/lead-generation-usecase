# KAN Growth Engine

Evidence-backed B2B account intelligence and supervised email outreach. This repository now contains the working
application (POC stage) in addition to the original build specification, which follows further below.

**State:** runs locally with fictional demo data and simulated email. Not deployed, not production-ready for real
outreach. See [docs/STATUS.md](docs/STATUS.md).

## Run the demo

Requires Node.js 22 or later (built with 26). No database server or API key is needed.

```bash
npm ci
```

```bash
npm run demo
```

`demo` creates `.env.local` with random local secrets, rebuilds the embedded database with demo data, builds and starts
the app at http://localhost:3000. Sign in with a demo account from the sign-in page; the password is `DEMO_PASSWORD` in
`.env.local`. **`demo` and `setup` wipe the local database.** To restart without wiping: `npm run start`.

Walkthrough: [docs/client/demo-script.md](docs/client/demo-script.md).

## Run on real data

Demo data is optional. `npm run setup:real -- --org "Your Company" --email you@example.com --name "Your Name"` creates a
workspace with no fictional records that discovers real companies (Wikidata), researches them, imports your own
contacts and signals from CSV, and keeps outbound paused. What is real, what is not, and how to connect email, a
language model and a data vendor: [docs/real-data.md](docs/real-data.md).

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Development server (run `npm run setup` once first) |
| `npm run verify` | Typecheck, lint, tests, workflow tests, secret scan, build |
| `npm run test` / `npm run test:workflow` | Unit and integration tests / durable workflow tests |
| `npm run db:reset` | Wipe and reseed the local database (stop the server first) |
| `npm run db:generate` | Create a migration after editing `src/db/schema.ts` |
| `npm run db:migrate` | Apply migrations (`DATABASE_URL` when set, otherwise embedded) |
| `npm run setup:real` / `use:demo` / `use:real` | Create a real-data workspace / switch settings |
| `npm run test:live` | Check the real public sources over the network |
| `npm run bootstrap` | Create the first organization and owner in a non-demo environment |
| `npm run smoke -- <url>` | Read-only checks against a running instance |

The embedded database allows one process at a time: stop the server before `db:*` commands.

## Documentation

- [Status, acceptance coverage and known limitations](docs/STATUS.md)
- [Phased execution roadmap](docs/product/roadmap.md)
- [Architecture gap matrix & dependency map](docs/architecture/gap-matrix.md)
- [Architecture decisions](docs/architecture-decisions.md)
- [Deployment and operations runbook](docs/runbook.md)
- [Demo script](docs/client/demo-script.md), [POC plan](docs/client/poc-plan.md), [client presentation](docs/client/presentation.html)

---

# Background & Design Reference

This repository originated from a product, architecture, engineering and deployment specification for a production-grade B2B lead-generation and supervised autonomous-marketing platform for KAN Infocom, and is being evolved phase-by-phase toward production readiness. See `docs/STATUS.md` for what is currently verified and what remains gated.

## Core Design Documents Present in Repository

1. `CLAUDE.md` — engineering guardrails and invariants.
2. `lead-generation-plan.md` — product vision, scope, operating model and end-to-end plan.
3. `architecture.md` — system boundaries, stack and architecture decisions.
4. `frontend-spec.md` and `backend-spec.md` — UI and server-side implementation contracts.
5. `agent-specifications.md` — agent contracts and safety boundaries.
6. `database-schema.sql` — initial SQL schema reference (active schema lives in `src/db/schema.ts` and `drizzle/`).
7. `security-compliance.md` — privacy, RBAC, and safety controls.
8. `acceptance-criteria.md` and `IMPLEMENTATION_TASKS.md` — acceptance baseline.
9. `deployment-vercel.md` and `docs/runbook.md` — deployment and operations runbooks.

## Product definition

KAN Growth Engine is a multi-user B2B growth workspace that discovers target companies, researches accounts and buying signals, identifies business decision-makers through approved data sources, scores prospects with explainable rules, creates personalized campaign drafts, executes only approved outreach, classifies responses, and hands qualified interest to sales.

It is **not** a bulk email blaster, a LinkedIn scraping bot, a guarantee of buying intent, or an autonomous system allowed to negotiate or make commercial commitments.

## Recommended implementation shape

- Next.js App Router + React + TypeScript for application UI and backend API.
- PostgreSQL (Neon or another supported managed provider via Vercel Marketplace), Drizzle ORM and SQL migrations.
- `pgvector` only where semantic retrieval is useful; core CRUD must not depend on vector search.
- Vercel Workflow SDK for durable research, campaign preparation, response processing and approval waits. Confirm exact SDK/API versions against current official docs.
- Vercel Queues only for suitable event fan-out/buffering; treat delivery as at-least-once and make handlers idempotent.
- Vercel Schedules or workflow scheduling for recurring monitoring, subject to current API/plan limits.
- AI SDK/provider adapter layer for OpenAI, Anthropic and Google-compatible providers, with schema-constrained outputs and cost controls.
- Auth.js or another well-supported OIDC provider behind an internal auth adapter; choose and document one implementation before coding.
- Zod validation at trust boundaries; no LLM-generated SQL or unguarded tool execution.

## KAN-specific assumptions to validate

The initial service taxonomy is based on KAN Infocom's public website and must be validated by business owners before campaigns are activated. Candidate service lines: Data & Analytics, Staff Augmentation, Application Services, HR Tech Solution, Cloud Analytics and Business Solutions. Do not invent customer outcomes, certifications, partnerships, case studies, endorsements or commercial claims.

Initial target markets proposed for discovery are India and UAE. Treat geographies, industries, persona targets, company-size thresholds, pricing and commercial claims as configurable assumptions—not fixed facts.

## Definition of done

A feature is not complete merely because it renders. It must have authorization, tenant scoping, validation, loading/empty/error states, auditability where applicable, tests, observability, documentation and working deployment configuration. Do not leave mocked data in production paths. Demo fixtures must be visibly labelled and disabled in production.

## Deployment note

The application can be deployed to Vercel, but production operation depends on external managed services. Vercel does not provide CRM data rights, contact-data rights, sender reputation, LLM budget or the legal basis for outreach. Provision and configure those independently. Never commit secrets.

## Important implementation instructions

Start Claude Code in the root of this folder/repository and ask it to follow `CLAUDE.md` and `IMPLEMENTATION_TASKS.md`. Build in milestones; do not attempt to generate the entire application in one unreviewed pass. Keep the outreach kill switch off until all policy, security, approval and provider checks have passed.

## Files in this kit

This package includes Markdown product and engineering specifications, SQL schema reference, OpenAPI skeleton, `.env.example`, prompt contracts and draft JSON seed data. It does not include the finished application source code, real provider credentials, production data, or an already-deployed Vercel project.
