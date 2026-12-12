# Session and password policy (M18)

Settings → Security → "Sign-in policy" (change needs `settings:manage`; audited as `security.policy_changed` with before/after and reason). API: `POST /api/v1/security/policy`.

| Setting | Range | Default | Effect |
|---|---|---|---|
| Longest session | 1–24 hours | 8 | Absolute limit from sign-in. |
| Inactivity sign-out | off, or 15–480 minutes | off | Ends the session after that long without a request. |
| Minimum password length | 12–64 | 12 | Invitation acceptance, password reset and change-password. |

How it works
- The browser cookie lives 24 hours (the longest allowed). `resolveSession` applies the policy of the organization the person is working in on every request, deletes the session when a limit is exceeded and returns a clear message. Tightening a limit therefore takes effect on each person's next request. Better Auth's own sliding refresh is off; activity is recorded in `auth_session.updated_at` at most every five minutes, so idle limits are accurate to about five minutes.
- Fixed password rules everywhere: not on a list of common passwords, not a repeated character or simple sequence, not built from the email address. A person in several organizations gets the strictest minimum among them. On reset, the rules are checked before the single-use link is consumed.
- Two-factor, SSO enforcement and retention are separate policies (see `mfa.md`, `identity.md`, `retention.md`).

Not implemented: password history/reuse checks, password expiry, breached-password lookups (the common-password list is a small built-in set, not a breach corpus), per-device session lists, concurrent-session limits, and rules for passwords set directly in the database (seed/demo users).
