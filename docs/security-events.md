# Security events (M20)

Settings → Security events (needs `audit:read`; CSV export also needs `export:create`). API: `GET /api/v1/security/events` and `/security/events/export` with `category` (`signin`, `access`, `policy`, `privacy`), `days` (1–180), `before`, `limit`.

One timeline from two sources:
- **Audit log** (this organization only), filtered to fixed prefixes: access changes (`user.`, `sso.`, `scim.`, `mfa.`, `auth.`, workflow action approvals), policy and settings (`security.`, `settings.`, CRM connection, integrations, outbound controls, enrichment budget), privacy and retention (`privacy.`, `retention.`, including legal hold).
- **Sign-in events** (`auth_events`, new in migration 0017): successful sign-ins (any method, recorded when the session is created), failed password sign-ins for a known address, and sessions ended by the organization's idle or maximum-age limit.

What is stored for a sign-in event: a hash of the address, the person's internal id when the address belongs to someone, a coarse network prefix (IPv4 /24 or IPv6 /48), the time and the kind. Never the address, password, code or full IP. The table is global like the other sign-in tables, so an organization only sees events of its own members; failed attempts against addresses nobody owns are kept for abuse analysis and shown to nobody. Events older than 180 days are deleted by the daily maintenance run.

The page also warns when a member has three or more failed sign-ins in the last 24 hours. Export is audited (`export.security_events`, with row count).

Not covered: failed second-factor attempts (the pending second step cannot be tied to a person before it succeeds; the plugin's own lockout still applies), failed SSO callbacks, per-event geolocation, alert delivery by email or webhook, and tamper-evident hashing of the audit log. The network prefix depends on the `x-forwarded-for` header set by your proxy; behind a proxy that does not set it, it is empty.
