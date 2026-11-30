# Vercel Deployment and Operations Runbook

## 1. Deployment target

Deploy the web application and API routes as a Next.js application on Vercel. Use managed PostgreSQL (for example, a Vercel Marketplace integration such as Neon) and a durable workflow engine compatible with Vercel (Vercel Workflow SDK is the preferred starting point). The deployment must not depend on a permanently running process inside a normal Vercel Function.

Vercel product capabilities, limits, regions, plans and SDK APIs change. Before implementation, Claude must check the current official documentation and installed package versions rather than copy stale examples. See `source-notes.md`.

## 2. Reference deployment topology

- Vercel project: Next.js app, route handlers, server actions only for appropriate short request/response operations.
- PostgreSQL: managed provider integrated through Vercel Marketplace; provision separate development/preview/production databases.
- Workflow runtime: durable, step-based background processing for research, enrichment, scoring, campaign orchestration and reply processing.
- Queue (optional): use only when the current platform/API is suitable; treat delivery as at-least-once and make consumers idempotent.
- Scheduled triggers: use a supported scheduler for recurring tasks; recurring workflows must be safe to run more than once.
- Blob/object storage: store approved campaign assets and exports, not secrets.
- External providers: CRM, email, data enrichment and LLM provider APIs through server-side adapters.
- Observability: structured logs, trace correlation, metrics, error monitoring and audit tables.

## 3. Architecture constraints for Vercel

- Do not perform long-running multi-account scraping/research inside a user-facing HTTP request.
- HTTP request handlers should validate, authorize, persist a command/job and return a status/resource ID promptly.
- Use durable workflow steps for work that must survive restarts, wait for human approval, retry, or execute on a schedule.
- Keep each workflow step bounded and checkpoint durable outputs between steps.
- Use concurrency caps and provider rate limits.
- Avoid assuming function duration is unlimited. Configure `maxDuration` only where appropriate and supported by the chosen plan/runtime.
- Do not rely on in-memory state, local filesystem persistence or process-level singleton locks.
- Do not rely on local filesystem writes for user-uploaded files; use object storage.
- Do not start an unawaited background promise from an API route and assume it will continue after the response.
- Use a separate worker platform only if a real use case exceeds the durable workflow model or current Vercel limits; document the reason and provider. This is an architecture exception, not the default.

## 4. Repository requirements

Claude must deliver:
- Next.js production build configuration.
- Vercel-compatible workflow registration and workflow entry points based on current official docs.
- Database migration scripts and a documented production migration process.
- Health/readiness endpoint that does not reveal secrets or internal topology.
- Secure webhook routes with provider signature verification.
- No secret value in `vercel.json`, source files or client environment variables.
- Clear separation of preview, staging and production resources.
- A `README.md` with exact commands for local run, tests, build, migration and deploy.

Do not create a speculative `vercel.json` or workflow configuration from memory. Generate the smallest config actually required by the selected current SDK and validate it with a preview deployment.

## 5. Required environment variables

Use `.env.example` as the canonical variable inventory. Keep actual values in Vercel Project Settings or the connected provider's secret manager. Validate required variables at server startup/build as appropriate, but ensure build-time evaluation does not require production-only secrets for static tooling.

Separate variables into:
- public app origin/brand configuration (only safe values may use `NEXT_PUBLIC_`);
- database URL and migration URL;
- auth/session secrets and OAuth configuration;
- LLM provider keys;
- CRM/email/enrichment provider keys;
- encryption/KMS key references;
- workflow and queue configuration;
- observability and error reporting.

Never place privileged keys in `NEXT_PUBLIC_*`. Do not use production credentials in Preview deployments.

## 6. Environment setup

### Local development
1. Install the repository's pinned Node.js version and package manager.
2. Copy `.env.example` to `.env.local`.
3. Create a local or isolated development PostgreSQL database.
4. Configure development-only auth and provider sandbox credentials.
5. Run migrations and seed fictional demo data.
6. Start the app and workflow development runtime using documented commands.
7. Run unit, integration and E2E checks.

### Preview
1. Connect Git repository to Vercel.
2. Configure Preview environment variables and preview database.
3. Configure allowed callback URLs and provider webhook test endpoints.
4. Deploy a pull request preview.
5. Run migration in a safe preview pipeline and validate smoke tests.
6. Never send real prospect emails from Preview; all outreach adapters default to sandbox/no-op unless explicitly configured for an authorized test.

### Production
1. Approve production architecture, privacy policy, sender configuration and vendor DPAs.
2. Create production database, backups, connection pooling and restricted credentials.
3. Configure production secrets and OAuth callback URLs.
4. Configure verified sender domains, SPF, DKIM and DMARC with the email provider/domain administrator.
5. Configure webhook secrets and endpoints.
6. Apply migrations using a controlled one-time release step; do not run destructive migrations automatically on every app instance start.
7. Deploy to production.
8. Run health checks and read-only smoke tests.
9. Keep the global outreach kill switch enabled until the authorized owner completes the launch checklist.
10. Run a small approved internal/test-recipient campaign before an external pilot.

## 7. Database migration and backup policy

- Use versioned SQL/Drizzle migrations committed to source control.
- Prefer backward-compatible expand/migrate/contract changes.
- Never drop or rewrite production data in an unreviewed migration.
- Test migrations against a copy/snapshot of representative data.
- Configure managed automated backups and point-in-time recovery if available on the chosen plan.
- Document restore steps and perform restore drills.
- Use separate migration credentials with elevated permissions; runtime credentials should be least-privileged.
- Verify RLS policies and tenant context after every schema change.

## 8. Domains and outbound email

- Use a dedicated authenticated sending domain/subdomain, chosen by KAN's email administrator.
- Configure SPF, DKIM and DMARC according to provider instructions.
- Verify sender identity and reply-to routing.
- Monitor bounce, complaint and unsubscribe webhooks.
- Start with low, controlled volumes approved by the provider and domain owner; do not promise a universal safe daily limit.
- Do not use purchased lists without provenance and legal review.
- The application must re-check suppression and eligibility immediately before dispatch.

## 9. Observability and alerts

Required fields in structured logs: timestamp, level, environment, request ID, trace ID, organization ID (non-sensitive internal ID), actor type, workflow ID, agent run ID, provider, normalized error code and duration. Avoid logging full contact lists, access tokens, email bodies or secrets.

Alert on:
- elevated API 5xx and latency;
- workflow failure/retry exhaustion;
- queue backlog or repeated delivery;
- provider 429/quota/credential failure;
- email bounce/complaint spike;
- suppression processing failure;
- unexpected campaign volume;
- RLS/authz errors;
- database saturation and migration failure;
- kill-switch activation.

## 10. Rollback and recovery

- Use Vercel deployment rollback for application code when compatible with schema changes.
- Database rollback must be a planned migration or restore procedure; do not assume code rollback reverses data migrations.
- Keep the kill switch enabled during recovery for any outreach-related incident.
- Reconcile external provider delivery status before retrying uncertain sends.
- Never blindly replay a non-idempotent campaign workflow.
- Record incident timeline, impact, remediation and restart approval.

## 11. Production launch checklist

- [ ] Production domain and TLS configured.
- [ ] Production DB, backups and restore test complete.
- [ ] Migrations reviewed and applied.
- [ ] RLS and tenant isolation tests pass against production-like environment.
- [ ] Authentication, MFA/roles and OAuth callbacks verified.
- [ ] Secrets configured and scanned.
- [ ] Monitoring and alert destinations configured.
- [ ] Workflow durability, retry and idempotency tests pass.
- [ ] Provider sandbox tests pass.
- [ ] Email domain authentication verified.
- [ ] Privacy/legal and vendor review signed off.
- [ ] Consent/eligibility, unsubscribe and suppression flows tested.
- [ ] Campaign approval and kill switch tested.
- [ ] External outreach remains disabled until an authorized launch approval.

## 12. Definition of deployment complete

A Vercel deployment is not production-ready because a deployment URL exists. It is complete only when build, migration, authentication, tenant isolation, workflow execution, monitoring, backup, provider sandbox checks, approval controls and production launch sign-off are all verified and documented.
