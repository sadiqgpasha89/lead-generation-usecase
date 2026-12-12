# Data retention

Settings, Data retention (`/app/settings/retention`). Requires `settings:manage`.

| Class | What is deleted | Minimum | Default |
|---|---|---|---|
| Workflow runs | Finished runs (and their tasks) older than the period; runs with an open task are kept | 90 days | 365 |
| Enrichment attempt log | Per-provider attempt records | 90 days | 365 |
| Agent runs | Finished runs and steps; queued, running and waiting runs are kept | 90 days | 365 |
| Intent observations | Readings older than the period | 180 days | 365 |
| Website chat sessions | Transcripts older than the period, and any past their own expiry date | 30 days | 90 |

Reply-content redaction is separate and still follows the Organization setting. **Never deleted by this feature:** the audit log, suppression lists, consent records, accounts and contacts.

## Behaviour
- Every class starts **off**. Enabling one is audited with a reason.
- A **preview** reports counts and changes nothing. A real manual run needs a reason.
- The cron maintenance route runs every enabled policy for every active organization, bounded to 10,000 rows per class per run, so large backlogs clear across several runs.
- **Legal hold:** while in force, all deletions are blocked (manual, scheduled, and reply redaction). Previews still work. Any settings manager can place a hold; only an owner can release it. Both are audited.
- Every run is stored with counts only. Deletion runs are audited.
- Housekeeping with fixed windows, not configurable: expired sign-in state and SSO state, password-reset tokens 30 days after expiry, rate-limit counters after 2 days, webhook de-duplication records after 90 days.

## Not covered
Retention of accounts, contacts, inbound submissions and campaign records is not automated (they are linked to consent, suppression and sales history). Use the existing erasure tooling. Backups are not touched; deleted rows persist in database backups until those expire. This is not legal advice or a compliance claim.
