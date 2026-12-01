# Backup, Restore, and Recovery Objectives

## Recovery Objectives (Initial Targets)
- **RPO (Recovery Point Objective):** <= 15 minutes (via managed PostgreSQL continuous WAL archiving / point-in-time recovery).
- **RTO (Recovery Time Objective):** <= 60 minutes (restore database branch/instance, verify RLS, switch `DATABASE_URL`, run smoke checks).

## Verification Drill Procedure
1. Provision a new restore branch/instance from the managed PostgreSQL PITR backup.
2. Point a staging instance at the restored `DATABASE_URL`.
3. Verify schema & RLS integrity:
   - `npm run db:verify-rls`
4. Verify application readiness:
   - `npm run smoke -- https://<staging-url>`
5. **Post-Restore Outbound Reconciliation (Mandatory before resuming sends):**
   - Keep organization kill switches **paused** (`outboundPaused = true`).
   - Re-apply any suppressions / unsubscribes recorded after the restore timestamp from webhook provider logs.
   - Run `reconcile` / `/api/cron/maintenance` to check `delivery_unknown` and `sending` messages against the email provider's idempotency lookup before re-enabling outbound.
6. Record drill date, RPO achieved, RTO achieved, and operator sign-off in `docs/STATUS.md`.
