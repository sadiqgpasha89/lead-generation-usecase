# Two-factor authentication (M13)

Authenticator-app codes (TOTP) and one-time backup codes, using Better Auth's `twoFactor` plugin. Secrets and backup codes are stored encrypted (table `auth_two_factor`, global like the other auth tables).

## Member flow
- **Settings → Security**: enter your password, scan the QR code (or type the key), confirm with a 6-digit code. Two-factor is not on until that code is accepted. Backup codes are shown once, after confirmation.
- **Sign-in**: password first; if two-factor is on, a second step asks for the code, or a backup code. The plugin rate-limits and locks repeated wrong codes.
- Turning it off and replacing backup codes both need the current password.

## Organization policy
- `settings:manage` can require two-factor for everyone (Settings → Security). The administrator must be enrolled first, so the change cannot lock them out. Audited as `mfa.required` / `mfa.optional` with a reason.
- Members without it can only reach the Security page (pages redirect there; the API answers 403 with an explanatory message). Enrolment itself runs through the auth endpoints, which stay reachable.
- **Single sign-on is not counted as a second factor.** The app cannot see how your identity provider authenticated the person, so SSO members still enrol. Members without a password cannot use the password-confirmed enrolment today; keep them optional or give them a password through the reset flow.

## Recovery
- `user:manage` can reset a member (lost device, no backup codes) from Settings → Users: the second factor is removed, all sessions are revoked, and the reset is audited (`mfa.reset`, with reason). Only an owner can reset an owner. You cannot reset yourself.
- A member's second factor belongs to their account, so it applies in every organization they belong to.

## Not covered
- Passkeys/WebAuthn, SMS or email one-time codes, trusted-device remembering and per-organization "SSO satisfies MFA" are not implemented.
- No live authenticator app or real identity provider was used in testing; tests generate RFC 6238 codes.
