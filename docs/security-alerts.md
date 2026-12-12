# Security alerts by webhook (M21)

Settings → Security alerts (needs `integration:manage`). API under `/api/v1/security/alerts`.

**Setup.** Add up to five webhooks: a name, a public https address (private, internal and credentialed addresses are refused; plain `localhost` is allowed outside production) and the rules to notify about. The signing secret (`whsec_…`) is shown once and stored encrypted. The address can hold a token, so the page shows only the host.

**Rules.** Legal hold placed or released; two-factor reset or policy change; SSO or SCIM changes; sign-in or organization policy changes; roles, invitations and access changes; privacy request opened or erasure completed; five or more failed sign-ins for one member in an hour (one alert per member per hour).

**Payload.** `{ event, at, organizationId, rule, auditId, actorUserId, objectType, objectId, outcome }` or, for failed sign-ins, `{ event, userId, failures, windowMinutes }`. Internal ids only: no names, addresses, reasons or other free text. Look the ids up in the app.

**Signature.** Header `x-kan-signature: t=<unix seconds>,v1=<hex>` where `v1 = HMAC-SHA256(secret, "<t>.<raw body>")`. `x-kan-delivery` is a stable id per delivery. Receivers should check the signature, reject timestamps more than a few minutes old and ignore delivery ids they have seen. Redirects are not followed; each request times out after 8 seconds.

**Delivery guarantees.** At least once. One delivery per webhook and event (unique key), so re-checking never duplicates. Failures retry after about 1, 5, 30, 120 and 720 minutes (with jitter), then stop as "dead"; the page shows status, attempts and the last error. Only events after a webhook was created, or after it was last turned on, are considered; history is never replayed.

**When checks run.** After any change made through the API (waits at most 3 seconds, never fails the request), from the daily maintenance run, and from "Check and send now". Events written by paths that do not go through the API, such as a sign-in, are picked up at the next of those, so failed sign-in alerts can be delayed by up to a day if nobody makes a change; use the button or a more frequent scheduler if you need faster.

**Not built:** email or chat delivery (this needs a verified sender or an app integration decision), a per-event "acknowledge" workflow, payload customisation, and secret rotation (delete and re-add the webhook). Tested against an in-process receiver, not a real alerting service.

## Email alerts (M22)

Owners and administrators can also be emailed when a selected rule fires (Settings → Security alerts → Email alerts, `integration:manage`, audited as `alerts.email_updated`).

- Recipients are the **active owners and administrators** of the organization, resolved when the event is queued and re-checked immediately before sending; someone who lost the role or was suspended in between is skipped (delivery marked `dead`).
- Same rules, de-duplication (unique per recipient and event), retry schedule (1/5/30/120/720 minutes with jitter) and five-attempt limit as webhooks.
- Turning rules on or widening them never replays earlier events (`since` timestamp).
- Messages hold the rule name, event name, UTC time and a link to the security events page. No reasons, member names or other free text.
- Sending uses the existing email adapter: **mock by default**; a real provider only sends in production with `OUTBOUND_ENABLED`. The sender is `SYSTEM_EMAIL_FROM`; real providers refuse to send without it (mock falls back to a placeholder address).
- Not verified against a real email provider; tests use in-memory providers only.

### Personal preferences (M23)

Each recipient can mute individual rules for themselves ("My email preferences" on the same page). The setting is per member and organization, audited as `alerts.email_preference_updated`, and only narrows what the organization already selected: it can never cause extra mail or turn on a rule. It is applied when the event is queued and checked again immediately before sending (a delivery muted in between is marked `dead` with "Muted by the recipient."). Webhooks are unaffected.
