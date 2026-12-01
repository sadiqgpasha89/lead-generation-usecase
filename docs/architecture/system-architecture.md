# System Architecture Overview

## Stack & Deployment Topology
- **Web & API Monolith:** Next.js 16 App Router + TypeScript strict mode (`src/app/`, `src/server/api.ts`).
- **Database & Multi-Tenancy:** PostgreSQL (managed Neon/RDS in `staging`/`preview`/`production`, embedded PGlite locally) with Drizzle ORM (`src/db/schema.ts`, `drizzle/` migrations). Tenant queries execute inside `withTenant(organizationId)` under unprivileged role `kan_app` enforcing PostgreSQL Row Level Security.
- **Durable Workflows:** Vercel Workflow SDK 5 (`src/workflows/`) orchestrating account research, discovery, content generation, reply classification, sales handoff, and outreach sequence sleeps.
- **AI & Policy Boundary:** Agents (`src/modules/agents/definitions.ts`) are pure schema-constrained proposals wrapped in `<untrusted_data>` delimiters. Deterministic code enforces scoring (`score-v1` / `score-v2`), eligibility (`policy-v1`), content QA, suppression (workspace + global), and hash-bound approvals.
- **Integrations:** Provider interfaces in `src/modules/integrations/` (`providers.ts`, `email.ts`, `crm.ts`, `llm.ts`) isolate domain logic from external vendors and block non-simulated outbound outside `APP_ENV=production && OUTBOUND_ENABLED=true`.
