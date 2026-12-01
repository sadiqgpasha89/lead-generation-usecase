# Incident Response Playbook

## Severity Classification
- **Critical (P1):** Potential cross-tenant exposure, unauthorized outbound send, credential leakage, or compromised suppression gate.
- **High (P2):** Elevated bounce/complaint spike, stuck workflows affecting active campaigns, provider outage, LLM budget exhaustion.
- **Medium (P3):** Single dead-letter job failure, prompt injection attempt flagged on inbound reply.

## Immediate Containment Steps
1. **Halt Outbound Immediately:** Click `Pause outbound` in the top bar (or `POST /api/v1/system/outbound/pause` with reason), and/or set `OUTBOUND_ENABLED=false`.
2. **Rotate Compromised Secrets:**
   - `AUTH_SECRET`: immediately invalidates all user sessions.
   - `WEBHOOK_SECRET`: stops forged webhook deliveries (update provider webhook config simultaneously).
   - `CRON_SECRET`: protects maintenance endpoints.
   - `SIGNING_SECRET`: rotate only with key-overlap if preserving existing unsubscribe links is required.
3. **Preserve Forensic Evidence:** Export relevant `audit_logs`, `operational_alerts`, and `dead_letter_jobs` records with their `correlationId` (`x-request-id`).
4. **Recover Safely:** Inspect `Operations & Alerts` (`/app/operations`), resolve root cause, replay idempotent dead-letter jobs, and resume outbound only with `owner` or `admin` sign-off.
