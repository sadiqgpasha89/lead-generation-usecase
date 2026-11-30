# Solution Architecture

## 1. Architecture decision
Start with a **modular Next.js full-stack application** deployed on Vercel. Use TypeScript across UI, API, domain logic and workflow definitions. This is the simplest path to deploy both frontend and backend on Vercel without operating an always-on Python service. Avoid microservices initially; preserve clear module boundaries so extraction remains possible.

## 2. Reference stack

| Concern | Default | Notes |
|---|---|---|
| Web app/API | Next.js App Router + TypeScript | Server Components and Route Handlers |
| UI | Tailwind CSS + shadcn/ui + Radix | Accessible reusable system |
| Forms | React Hook Form + Zod | Validate again on server |
| Tables | TanStack Table | Server-side pagination/filtering |
| Charts | Recharts or equivalent | Honest empty states |
| ORM | Drizzle ORM | Typed schema and SQL migrations |
| Database | Managed PostgreSQL, suggested Neon | Via Vercel Marketplace; pooled/serverless-compatible connection |
| Vector | pgvector (optional) | Semantic KB retrieval only; core CRUD must not depend on it |
| Durable workflows | Vercel Workflow SDK | Verify current version and deployment integration |
| Queue | Vercel Queues (optional) | Beta at planning time; at-least-once; idempotency required |
| Scheduling | Vercel Schedules / workflow sleeps | Verify current API and plan support |
| AI | Vercel AI SDK + provider adapters/AI Gateway | Structured outputs and cost controls |
| Auth | Auth.js/OIDC or selected managed auth | Decide one provider and document it |
| Email | Provider adapter | Choose after KAN discovery; mock locally |
| CRM | Adapter for KAN's chosen CRM | Do not assume product in use |
| Monitoring | Vercel Observability + structured logs/OpenTelemetry | Redact PII/secrets |
| Testing | Vitest, Testing Library, Playwright | Include API/workflow/auth tests |

## 3. Logical architecture

```mermaid
flowchart TB
  U[Marketing / Sales / Admin] --> UI[Next.js application]
  UI --> API[Route handlers]
  API --> AUTH[Auth and RBAC]
  API --> DOMAIN[Domain services]
  DOMAIN --> REPO[Repositories / Drizzle]
  REPO --> PG[(Managed PostgreSQL)]
  API --> WF[Durable Workflow SDK]
  WF --> AG[Bounded agent modules]
  AG --> AI[AI SDK / Model gateway]
  AG --> TOOLS[Typed provider tools]
  TOOLS --> DATA[Licensed data providers]
  TOOLS --> CRM[CRM]
  TOOLS --> MAIL[Email provider]
  TOOLS --> CAL[Calendar]
  WF --> PG
  PG --> ANALYTICS[Analytics queries]
  ANALYTICS --> UI
```

## 4. Code-level module boundaries

`src/modules/` contains domain modules. API routes should call these services rather than duplicate business logic.

- `auth`: session, organization context, identity.
- `organizations`: memberships, settings, policy.
- `catalogue`: service offerings and approved claims.
- `icp`: profile schemas, versioning, validation.
- `accounts`: discovery, normalization, dedupe and lifecycle.
- `contacts`: business contacts, provenance, verification, links.
- `signals`: ingestion, evidence, review and expiry.
- `scoring`: pure deterministic calculations.
- `campaigns`: lifecycle, audiences and approval state.
- `content`: assets, revisions and QA.
- `outreach`: sequences, eligibility, idempotent execution and provider events.
- `replies`: reply ingestion, classification and routing.
- `sales`: qualification, opportunities and meetings.
- `agents`: bounded AI task implementations and schemas.
- `workflows`: durable orchestrations and triggers.
- `integrations`: CRM, contact data, email, calendar, analytics and LLM adapters.
- `governance`: consent/eligibility, suppression, approval, kill switch.
- `analytics`: metric definitions, queries and attribution.
- `audit`: append-only application audit events.

## 5. Recommended repository layout

```text
src/
  app/
    (auth)/
    (dashboard)/
    api/v1/
    api/webhooks/
  components/{ui,layout,shared}/
  modules/{auth,organizations,catalogue,icp,accounts,contacts,signals,scoring,campaigns,content,outreach,replies,sales,agents,integrations,governance,analytics,audit}/
  workflows/
  lib/{auth,db,env,logger,errors,rate-limit}/
drizzle/{migrations,seed}/
e2e/
scripts/
prompts/
```

## 6. Request/data flow
1. Authenticate and resolve active organization.
2. Validate payload/query values.
3. Check permissions and business policy.
4. Run organization-scoped repository operation.
5. For long-running work, create durable workflow and return HTTP 202 with run ID.
6. Workflow steps persist results; external effects use idempotency keys.
7. Agents receive minimal structured context and typed tool access.
8. Validate/normalize provider responses before persistence.
9. Write audit events transactionally with important transitions.
10. UI follows status through bounded polling or supported realtime updates.

## 7. Reliability
- Prefer durable workflows for multi-step work, approval waits, retries and delays.
- Keep workflow steps replayable; use idempotency for all external side effects.
- If queues are used, consumers must handle duplicate delivery.
- Keep HTTP endpoints short: validate, authorize, persist, start workflow, return 202.
- Provider calls use timeouts, bounded exponential backoff with jitter and circuit breaker/disable controls.
- Do not retry permanent errors such as invalid credentials, invalid recipients, suppression or policy denial.

## 8. Multi-tenancy
Every business row has `organization_id` or is reachable through an organization-scoped parent. Repository APIs require validated `OrganizationContext`. Use tenant-scoped unique constraints and indexes. Consider PostgreSQL RLS as defense in depth. If RLS uses session variables, set them transaction-locally to prevent pooled connection leakage. Test cross-tenant access attempts.

## 9. AI architecture
Every LLM call records task, provider/model/version, prompt version, structured input/output schemas, token/cost ceiling, timeout/retry, redaction policy and source IDs. Never send entire CRM records or unnecessary personal data. Do not allow LLMs to generate SQL or arbitrary tool names/URLs.

## 10. Architecture decisions

**ADR-001 — Next.js monolith first:** simpler deployment and typed shared contracts; revisit if independent scaling, Python-only ML libraries, team boundaries or data residency require extraction.

**ADR-002 — Durable Workflow SDK:** use for research, sequence delays, approval waits and reply processing; verify current semantics and ensure idempotency.

**ADR-003 — PostgreSQL system of record:** strong relational constraints for accounts, contacts, consent, campaigns and audit.

**ADR-004 — Deterministic governance/scoring:** LLMs propose/classify/draft; code determines final score and permission.

**ADR-005 — Provider adapters:** isolate vendor API details and preserve mock implementations for tests.
