# Single sign-on and SCIM provisioning

Settings, Identity (`/app/settings/identity`). Requires the `user:manage` permission (owner and administrator).

**Status:** implemented and tested against a local fake OpenID provider and a SCIM client simulated in code. **Not yet verified against a live identity provider** (Okta, Entra ID, Google Workspace and so on). Test in a staging tenant first. SAML is not implemented.

## SSO (OpenID Connect, authorization code with PKCE)

Setup order: save connection, add and verify a domain, test, activate.

1. Register the app at your provider as a web application. Redirect URI: `APP_URL/api/sso/callback` (shown on the page). Scopes used: `openid email profile`.
2. Save the issuer, client ID and client secret. The secret is encrypted with AES-256-GCM using a key derived from `AUTH_SECRET` and is never returned. **Rotating `AUTH_SECRET` makes the stored secret unreadable; re-enter it.** Changing the issuer, client ID or secret returns the connection to draft.
3. Add each email domain and publish the DNS TXT record shown (`_kan-verify.<domain>` with `kan-verify=<token>`). A verified domain belongs to one organization; public mail domains cannot be claimed.
4. Test (fetches the discovery document), then Activate.

Sign-in: the login page's "Sign in with single sign-on" button looks up the verified domain of the typed email.

### Controls
- State, nonce and PKCE verifier are single-use and expire in 10 minutes. The ID token's signature, issuer, audience, expiry, nonce and `email_verified === true` are all checked. Algorithms limited to RS256, PS256, ES256.
- The email in the token must be on a domain this organization verified. This is what prevents an organization's identity provider from signing in as someone else's user.
- Existing users are matched by email and must hold an active membership. Deactivated members stay out. Accounts are created at first sign-in only when "create accounts automatically" is on, with the configured role, which can never be owner or administrator.
- "Require SSO" blocks password sign-in for people on the verified domains. Owners of the organization keep password access as a break-glass path. Only an owner can activate an enforced connection.
- Provider endpoints must be https and, outside development, public host names. This reduces server-side request forgery risk but does not eliminate it (DNS can still point elsewhere).
- Failures reach the browser as one generic message; the reason is logged without personal data. Configuration, test, activation, domain changes and every SSO sign-in are audited.

### Known limits
- Providers that do not send `email_verified: true` (some Entra ID configurations) are rejected. Configure the provider to release a verified email claim.
- No logout propagation or session sync with the provider. App sessions last 8 hours.
- One connection per organization. No SAML, no group-to-role mapping.

## SCIM 2.0 (users only)

Create a token on the same page and give your provider the base URL `APP_URL/api/scim/v2` and the token as a bearer token. Tokens are stored hashed, expire (default 180 days) and can be revoked.

Supported: `GET/POST /Users`, `GET/PUT/PATCH/DELETE /Users/:id`, filters `userName eq` and `externalId eq`, pages of up to 100, `/ServiceProviderConfig`, `/ResourceTypes`. Not supported and advertised as such: groups, bulk, sort, ETags, password changes.

### Rules
- `userName` is the email and must be on a verified domain. It cannot be changed through SCIM.
- Provisioned people get the token's default role. A role sent by the provider is ignored. Owners and administrators cannot be modified or deactivated through SCIM (HTTP 403).
- DELETE and `active: false` deactivate the membership and end the person's sessions. Nothing is erased; use the privacy erasure tools for that. The provider can reactivate a person.
- A person's name is only changed when this is their only organization.
- Unknown attributes are ignored, because providers send many. Every change is audited with actor type `provider`.
- Tokens are scoped to one organization; other organizations' users return 404.

## Environment variables
None new. Uses `AUTH_SECRET` and `APP_URL`.
