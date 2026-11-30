# Claude Code Implementation Checklist

Use this as the working task ledger. Update checkboxes only after code, tests and documentation are actually complete. Do not mark tasks done because a placeholder file or UI mock exists.

## 0. Repository and decisions
- [ ] Inspect current repository and preserve existing working code.
- [ ] Read all context documents and resolve contradictory assumptions.
- [ ] Verify current Vercel/Next.js/Workflow SDK documentation and plan limits.
- [ ] Create ADRs for auth, database, ORM, workflow runtime, LLM provider, CRM, email and enrichment sources.
- [ ] Confirm service catalogue, MVP service lines, geographies and KAN proof points with owner.
- [ ] Confirm data provider terms, CRM authority, email provider and market/legal policy.

## 1. Application foundation
- [ ] Create/pin package manager, Node runtime and dependency lockfile.
- [ ] Configure Next.js App Router, TypeScript strict mode, lint, formatting and tests.
- [ ] Configure UI library, tokens, responsive shell and accessible components.
- [ ] Implement authentication, sessions and organization membership.
- [ ] Implement RBAC policy layer and server-side authorization.
- [ ] Implement PostgreSQL, Drizzle schema and versioned migrations.
- [ ] Implement transaction-scoped organization context and RLS.
- [ ] Implement environment validation, structured errors, request IDs and audit log.
- [ ] Implement CI for typecheck, lint, tests and production build.

## 2. Service catalogue and ICP
- [ ] Implement service catalogue CRUD, approved capabilities and claim library.
- [ ] Import draft service catalogue with `draft_requires_kan_owner_validation` status.
- [ ] Build ICP create/edit/version workflows and validation.
- [ ] Build ICP builder, service selection and geography/industry filters.

## 3. Account/contact intelligence
- [ ] Implement account schema, service, repository and API.
- [ ] Implement account import/discovery adapter interface and mock provider.
- [ ] Implement source/provenance schema and evidence panel.
- [ ] Implement account normalization and deduplication review.
- [ ] Implement contact schema and account association evidence.
- [ ] Implement contact provider abstraction with mock provider.
- [ ] Implement verification/confidence/freshness states.
- [ ] Implement suppression and contact eligibility before campaigns.

## 4. Signals and scoring
- [ ] Implement signal taxonomy, source evidence and expiry.
- [ ] Implement signal detection adapter/workflow.
- [ ] Implement deterministic scoring engine and versioned weight config.
- [ ] Implement score dimension explanation and history.
- [ ] Test unknown/missing evidence, stale signals and exclusion rules.

## 5. Agent runtime
- [ ] Implement LLM provider abstraction and model configuration.
- [ ] Implement typed tool registry with least-privilege agent access.
- [ ] Implement prompt versioning, output validation, budget/time limits and trace IDs.
- [ ] Implement durable account research workflow.
- [ ] Implement contact enrichment and signal workflows.
- [ ] Implement scoring explanation agent (agent cannot change score).
- [ ] Implement Agent Control Center and run detail.
- [ ] Test retries, replay, prompt injection and invalid output handling.

## 6. Campaign and content
- [ ] Implement campaign, audience and sequence schema/services.
- [ ] Implement campaign builder and audience preview.
- [ ] Implement approved KAN knowledge base and claim provenance.
- [ ] Implement content generation and revision history.
- [ ] Implement content QA flags and compliance preview.
- [ ] Implement approval workflow with immutable version/hash binding.
- [ ] Test approval invalidation after material edits.

## 7. Outreach and replies
- [ ] Implement mock email adapter as default.
- [ ] Select and implement one approved email provider adapter.
- [ ] Implement send-intent idempotency and final dispatch eligibility checks.
- [ ] Implement durable sequence workflow, throttling and quiet hours.
- [ ] Implement provider webhooks with signature verification and replay protection.
- [ ] Implement suppression/unsubscribe/complaint processing.
- [ ] Implement reply storage/classification and human review queue.
- [ ] Implement CRM adapter only after KAN confirms the CRM.
- [ ] Implement sales handoff and calendar integration if approved.
- [ ] Test race condition: unsubscribe after queue but before dispatch.

## 8. Analytics and operations
- [ ] Define KPI metric contracts and attribution model.
- [ ] Implement analytics dashboard and authorized exports.
- [ ] Add provider status, token/cost usage and agent failure views.
- [ ] Implement rate limiting, concurrency limits and circuit breakers.
- [ ] Implement observability, alerts, backup and restore runbooks.
- [ ] Implement retention/export/deletion mechanisms.

## 9. Verification and launch
- [ ] Pass all acceptance criteria in `acceptance-criteria.md`.
- [ ] Pass `testing-qa.md` critical tests and security gates.
- [ ] Run dependency and secret scans.
- [ ] Run load, accessibility and security tests.
- [ ] Complete Vercel Preview deployment and smoke tests.
- [ ] Configure production database, auth and secrets independently.
- [ ] Complete legal/privacy and vendor review.
- [ ] Complete email sender authentication and provider sandbox validation.
- [ ] Keep outreach disabled until all production gates and launch approvals are signed off.
- [ ] Verify production URL, health check and smoke test before reporting deployment complete.

## Milestone reporting format
At the end of each milestone, report:
1. Completed routes/screens/services/migrations.
2. Tests run and exact pass/fail counts.
3. Provider integrations live vs mock/stub.
4. Security and authorization controls completed.
5. Known gaps and decisions needed from KAN.
6. Commands to run locally and deployment status.
