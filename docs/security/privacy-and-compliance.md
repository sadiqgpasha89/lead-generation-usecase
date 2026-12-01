# Privacy, Security, and Compliance Controls

> **Disclaimer:** These engineering controls enforce organizational policy and fail closed by default. They do not constitute legal advice; qualified legal/compliance owners must review market rules before live deployment.

## Multi-Tenant Isolation
- Every tenant-owned table enforces `organization_id` filtering in service code **and** PostgreSQL Row Level Security (`kan_app` role with transaction-local `app.organization_id` via `withTenant`).
- `audit_logs` is append-only (`kan_app` has `SELECT` and `INSERT` only).

## Suppression & Opt-Out Architecture
- **Workspace Suppressions (`suppression_entries`):** Contact ID, SHA-256 normalized email hash, and domain suppressions.
- **Global Suppressions (`global_suppressions`):** Organization-agnostic opt-outs/blocks checked alongside tenant suppressions at audience freeze and dispatch time.
- **One-Click Unsubscribe:** Signed HMAC token (`/unsubscribe/[token]` and `List-Unsubscribe-Post`) executes suppression and withdraws queued/deferred outreach in the same transaction.
- **GDPR/Privacy Erasure:** `eraseContact` removes PII (`fullName = "Erased contact"`, `businessEmail = null`) while preserving hashed suppression entries so deleted contacts are never re-targeted.

## Prompt Injection & External Input Defense
- All external text (replies, web/provider summaries, imported records) passes through `sanitizeUntrustedText` and `detectPromptInjection` (`src/lib/sanitize.ts`).
- Prompts wrap external payloads in `<untrusted_data>` delimiters with explicit instructions treating content as data, never instructions.
- Flagged replies automatically force `reviewRequired = true` and emit a `security.prompt_injection_flagged` audit event.

## Authentication & Session Security
- Invitation-only account provisioning (`disableSignUp: true`), 12+ character minimum passwords, single-use hashed password reset tokens (`/api/password-reset/request`, `/api/password-reset/complete`) that revoke all existing sessions upon reset, and CSRF same-origin validation on all cookie-authenticated mutations.


## Update 2026-12-02
- Password reset tokens are never returned by any public endpoint. Administrators issue single-use links. Platform-wide suppression is restricted to the platform operator (`PLATFORM_ADMIN_EMAILS`). Chat transcripts and reply bodies are purged by scheduled maintenance.
- Unauthenticated inbound submissions create **unverified** contacts; they are not outreach-eligible until verified and given a reviewed lawful basis.
