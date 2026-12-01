# Deployment Runbook (Development, Staging, Production)

## Environment Matrix
| Environment | `APP_ENV` | Database | `DEMO_MODE` | Outbound Email |
|---|---|---|---|---|
| Local Dev | `local` | PGlite (`.data/pglite`) or local Postgres | `true` (optional) | `mock` only |
| Automated Test | `test` | In-memory PGlite (`memory://`) | `true` | `mock` only |
| Staging / Preview | `staging` or `preview` | Managed PostgreSQL (`DATABASE_URL` required) | Optional (`false` recommended) | `mock` only (`OUTBOUND_ENABLED=false`) |
| Production | `production` | Managed PostgreSQL (`DATABASE_URL` required) | **Forbidden** (`parseEnv` throws if `true`) | Requires `OUTBOUND_ENABLED=true`, verified sender & approved adapter |

## Pre-Release Checklist
1. CI gate passes on the release commit (`typecheck`, `lint`, `test`, `test:workflow`, `secrets:scan`, `npm audit`, `build`).
2. Take a point-in-time snapshot / backup on managed PostgreSQL before applying schema migrations.
3. Run migrations against a staging clone of production first:
   - `DATABASE_URL=<staging_url> npm run db:migrate`
   - `DATABASE_URL=<staging_url> npm run db:verify-rls`
4. Deploy preview/staging build and execute smoke verification:
   - `npm run smoke -- https://<staging-host>`
5. Apply migrations on production (`npm run db:migrate`) and verify `GET /api/health` and `GET /api/ready`.
6. Verify `OUTBOUND_ENABLED=false` unless the named launch approver has signed off on sending domain, suppression, and provider readiness.

## Rollback Procedure
1. Immediately pause outbound via the UI kill switch (`Pause outbound`) or set `OUTBOUND_ENABLED=false` and redeploy.
2. Roll back the application deployment in Vercel to the previous verified deployment.
3. If a migration introduced breaking changes, restore managed PostgreSQL from the pre-release PITR snapshot (do not run destructive down-migrations blindly on live data) and replay/reconcile outbound state per `docs/operations/backup-restore.md`.
