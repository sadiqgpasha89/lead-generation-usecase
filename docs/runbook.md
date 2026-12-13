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

## Public demo on the production URL

`PUBLIC_DEMO_ON_VERCEL_PRODUCTION` in `src/lib/env.ts` is `true`, so a **Vercel production** deployment runs as a public demo of the fictional workspace. Only `DATABASE_URL` is required. Use a database that holds nothing but the demo; every production build migrates it, seeds it (idempotent) and sets the demo logins' password.

- **Secrets:** if `AUTH_SECRET`, `SIGNING_SECRET` or `WEBHOOK_SECRET` are not set, each is derived with HMAC-SHA256 from `DATABASE_URL`, which is itself server-only. So every instance agrees without a secret in source control. Setting real values overrides the derivation; rotating the database password rotates the derived keys and signs everyone out.
- **Sign-in:** visitors choose a role on `/login` (one-click demo sign-in, `POST /api/demo/sign-in`, rate-limited). The demo password is `DEMO_PASSWORD` when set, otherwise also derived from `DATABASE_URL`.
- **Safety:** email is forced to the simulated adapter and `OUTBOUND_ENABLED=false`. Visitors cannot change users, settings, integrations, CRM, SSO/SCIM, security, MFA, service accounts, privacy, retention, enrichment configuration or the outbound kill switch (`src/modules/auth/public-demo.ts`). Two-factor enrolment is refused so nobody can lock the shared logins. Other changes to the fictional data are allowed and persist until the database is reseeded.
- **APP_URL** defaults to `https://$VERCEL_PROJECT_PRODUCTION_URL` on Vercel.
- **Turning it off** before production holds real data: set `DEMO_DEPLOYMENT=false` in Vercel (or the constant to `false`), set the three secrets, point `DATABASE_URL` at the real database and run migrations deliberately. Without the public demo, production never migrates or seeds and keeps demo mode off.

If required variables are missing, the sign-in page shows "This deployment is not configured yet" with the missing variable names (never values), workspace pages redirect to sign-in, and `/api/ready` returns `503 {"reason":"configuration_incomplete"}`.

**Setting the demo password on a preview:** set `DEMO_PASSWORD` (12+ characters) as a sensitive Preview variable, add `DEMO_RESET_PASSWORDS=true`, redeploy, then delete `DEMO_RESET_PASSWORDS`. The build re-applies the password to the fictional demo logins and ends their sessions. It refuses to run outside demo mode.
