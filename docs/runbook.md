# Deployment and operations runbook

**Nothing has been deployed.** The Vercel steps below have not been executed or verified.

## Deploy to a Vercel preview
1. Put the project in a private Git repository and import it into Vercel (Next.js preset).
2. Provision managed PostgreSQL (for example Neon from the Vercel Marketplace), separate for preview and production.
3. Set environment variables (names in `.env.example`): `APP_URL`, `DATABASE_URL`, `AUTH_SECRET`, `SIGNING_SECRET`,
   `WEBHOOK_SECRET`, `CRON_SECRET`. Optional: `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `LLM_MODEL`,
   `LLM_DAILY_BUDGET_USD`. Preview demo only: `DEMO_MODE=true`.
4. Apply migrations once per release from a trusted machine or CI job: `npm run db:migrate`. The migration role must be
   allowed to create the `kan_app` role and grant it to itself. Verify this on the chosen provider.
5. First user: `npm run bootstrap` (variables listed in `scripts/bootstrap-owner.ts`). For a preview demo: `npm run db:seed`.
6. Deploy, then `npm run smoke -- https://<url>`.
7. Check Workflow runs in the Vercel dashboard, and confirm that current plan limits cover Workflow, function duration
   and the cron schedule in `vercel.json` (daily).

`db:migrate`, `db:seed` and `bootstrap` read `.env.local` if present. Use a separate, uncommitted environment for
deployed databases and never point a local `.env.local` at production by habit.

## Before any real outreach (all required)
Production email adapter and webhook verification; authenticated sending domain (SPF, DKIM, DMARC); licensed data
source; legal and privacy sign-off per market; reviewed lawful-basis records; tested unsubscribe, bounce and complaint
handling on the provider sandbox; alerting; a restore drill; named launch approver. Keep outbound paused until then.

## Incident response
1. **Pause outbound** (header button; owner, admin or marketing manager).
2. Revoke affected provider keys; rotate `AUTH_SECRET` (signs out everyone) and `WEBHOOK_SECRET` as needed.
   Rotating `SIGNING_SECRET` breaks unsubscribe links already sent: prefer not to, or add key overlap first.
3. Preserve audit log and provider evidence. Identify tenants, recipients and data affected.
4. Notify the security and privacy owner; follow notification obligations.
5. Fix, test, record the cause. Only an owner or admin resumes outbound, with a reason.

## Common situations
| Symptom | Action |
|---|---|
| Messages stuck `deferred` | Read the note column: kill switch, send window, caps or paused recipient |
| `delivery_unknown` | Reconciled automatically on next processing; never resend by hand |
| Failed agent run | Open the run, read the error code, use Retry (safe to repeat) |
| Sequence not advancing | Campaign outreach page, "Process due messages"; the daily cron is the safety net |
| Approval shows stale | Content, configuration or policy changed: resubmit |

## Backup and restore
Enable the provider's automated backups and point-in-time recovery. Restore into a new database, run `npm run smoke`
against an instance pointed at it, reconcile provider delivery state for the gap, then switch `DATABASE_URL`.
Re-apply suppressions recorded after the restore point before resuming outbound. **This drill has not been performed.**

## Scheduled maintenance
`GET /api/cron/maintenance` with `Authorization: Bearer $CRON_SECRET` expires signals, purges reply text past
retention, reconciles deliveries and dispatches overdue messages.

## Observability
Structured JSON logs with redaction; every API error carries a request id; agent runs and audit log are queryable in
the app. Alerting and tracing export are **not** configured.

## Vercel preview deployment

`vercel.json` runs `scripts/vercel-build.sh`. For **preview** builds it applies migrations and, when `DEMO_MODE=true`, seeds the labelled fictional demo workspace (idempotent) before `next build`. Production builds never migrate or seed: run `npm run db:migrate` deliberately. Preview needs `DATABASE_URL`, `AUTH_SECRET`, `SIGNING_SECRET`, `WEBHOOK_SECRET`, `CRON_SECRET`, `DEMO_PASSWORD` (12+ characters) and the mock-mode variables. Preview deployments sit behind Vercel Deployment Protection, so testers must be signed in to Vercel with access to the team.

## Public demo showcase on the production URL

To make the project's production URL a public, read-only-style showcase with the fictional demo workspace (for example for marketing), use a **dedicated showcase database**, never a real customer database. In Vercel → Project → Settings → Environment Variables, scope **Production**:

| Variable | Value |
|---|---|
| `DATABASE_URL` | A dedicated showcase Postgres database (for example a separate Neon branch) |
| `AUTH_SECRET`, `SIGNING_SECRET`, `WEBHOOK_SECRET` | 32+ random characters each (`openssl rand -base64 32`) |
| `APP_URL` | The production URL, e.g. `https://kan-growth-engine.vercel.app` |
| `DEMO_MODE` | `true` |
| `DEMO_DEPLOYMENT` | `true` |
| `DEMO_PASSWORD` | 12+ characters; share it with the people you give the demo to |

Redeploy production. `scripts/vercel-build.sh` then migrates and seeds the showcase database (idempotent). The environment parser forces `EMAIL_PROVIDER=mock` and `OUTBOUND_ENABLED=false` whenever `DEMO_DEPLOYMENT=true`, so a showcase can never send real email. Without `DEMO_DEPLOYMENT=true`, production keeps demo mode off and never migrates or seeds.

If required variables are missing, the sign-in page shows "This deployment is not configured yet" with the missing variable names (never values) and `/api/ready` returns `503 {"reason":"configuration_incomplete"}` instead of crashing. The public product page at `/` needs no configuration.

**Setting the demo password on a preview:** set `DEMO_PASSWORD` (12+ characters) as a sensitive Preview variable, add `DEMO_RESET_PASSWORDS=true`, redeploy, then delete `DEMO_RESET_PASSWORDS`. The build re-applies the password to the fictional demo logins and ends their sessions. It refuses to run without `DEMO_MODE=true`, and in production unless `DEMO_DEPLOYMENT=true` (showcase only).
