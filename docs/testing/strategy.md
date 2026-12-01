# Testing and Evaluation Strategy

## Test Pyramid
1. **Unit Tests (`tests/unit/`):** Deterministic scoring (`scoring.test.ts`), policy/eligibility/suppression/content QA/webhook signature checks (`safety.test.ts`), prompt injection & sanitization checks.
2. **Integration Tests (`tests/integration/`):** Database access, PGlite/Postgres RLS isolation, authorization RBAC, approvals hash invalidation, outreach idempotency/reconciliation, global suppression, password reset lifecycle, operational alerts & dead-letter replay.
3. **Durable Workflow Tests (`tests/integration/durable.workflow.test.ts`):** Real `@workflow/vitest` runtime verifying durable research, replay safety, and durable sequence sleeps.
4. **End-to-End Smoke (`scripts/smoke.ts` & `npm run verify`):** TypeScript strict check, ESLint, Vitest suites, secret scan, Next.js production build, and live HTTP smoke checks.
5. **RLS Verification (`npm run db:verify-rls`):** Executable check against local PGlite or hosted `DATABASE_URL`.
