# Architecture decisions

| # | Decision | Reason | Revisit when |
|---|---|---|---|
| 1 | Next.js 16 App Router monolith, TypeScript strict | One deployable, typed contracts end to end | Independent scaling or Python-only ML is needed |
| 2 | PostgreSQL with Drizzle. Embedded PGlite locally, managed Postgres (`DATABASE_URL`) when deployed | Zero-setup demo on real Postgres semantics, including row level security | Never use PGlite in deployed environments (enforced) |
| 3 | Tenant isolation twice: explicit organization filters plus RLS under role `kan_app`, set transaction-locally | A missed filter cannot cross tenants; pooled connections cannot leak context | — |
| 4 | Better Auth, email and password, database sessions, no public sign-up, invitation links | Maintained library; self-contained for a POC | Client needs SSO/OIDC or MFA |
| 5 | Roles follow `security-compliance.md` (8 roles). The SQL reference lists a different set | The acceptance criteria point to the security document | Owner decides otherwise |
| 6 | Vercel Workflow SDK 5 for research, drafting, classification, handoff and sequences. Business state stays in PostgreSQL | Durable sleeps and retries without a worker service | Plan limits or volume require another runtime |
| 7 | Agents are typed functions with no tools. Provider adapter: offline `mock` (default) or the official Anthropic SDK (`claude-opus-5-5`, structured output, refusal fallback, one repair attempt) | Demo works offline and free; deterministic code keeps all permissions | Another model vendor is required |
| 8 | Deterministic scoring (`score-v1`), eligibility (`policy-v1`) and content QA | Explainable and testable; a model cannot grant permission | Rules change: bump the version |
| 9 | Approval binds a hash of content, configuration, sender, policy and the frozen audience; recomputed at every send | Any material change voids approval | — |
| 10 | Only `mock` email is implemented. Real sending additionally requires production and `OUTBOUND_ENABLED=true` | No vendor chosen; accidental sends are impossible | Vendor selected |
| 11 | No CRM, calendar or licensed data adapter. CSV import and a fictional demo directory | Never assume vendors or data rights | Client confirms systems |
| 12 | One catch-all API route with a declared route table; authorization lives in services | Consistent validation, CSRF, rate limiting and errors | A public API or OpenAPI contract is required |
