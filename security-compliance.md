# Security, Privacy and Compliance Specification

## 1. Purpose and release rule

This platform processes company data, professional contact data, campaign activity and sales conversations. Security and lawful processing are product requirements, not optional enhancements. The application must not launch outbound campaigns until the organization has configured its jurisdictions, lawful-basis/consent rules, sender domains, suppression handling and approval policy.

This document is an engineering control specification, not legal advice. KAN's legal/privacy owner must approve the final jurisdictional policy, retention schedule, privacy notices, terms, processor agreements and channel-specific rules before production use.

## 2. Security principles

- Secure by default; least privilege; deny by default.
- All tenant-owned rows must be scoped to an organization/workspace.
- Authenticate every protected request and authorize every resource action server-side.
- Never rely on frontend route guards as the security boundary.
- Treat external data, model output, email content, uploaded files and web pages as untrusted input.
- Keep secrets only in managed environment variables/secrets stores; never in source, prompts, database rows or client bundles.
- Log security-relevant events while minimizing personal data in logs.
- Prefer audited provider integrations over scraping or browser automation.
- Separate drafting, approval and execution permissions.

## 3. Authentication and authorization

### 3.1 Authentication

Use a maintained authentication library compatible with the selected Next.js version and deployment model. Support secure session cookies, OAuth/OIDC where configured, account recovery and optional MFA. Cookies must be `HttpOnly`, `Secure` in production, and an appropriate `SameSite` value. Rotate/revoke sessions on password reset, account disablement and role changes where supported.

### 3.2 Roles

Minimum roles:

| Role | Permissions |
|---|---|
| `owner` | Workspace configuration, users, integrations, policies, all data and emergency stop |
| `admin` | Users (except ownership transfer), settings, sources, campaigns, approvals and reporting |
| `marketing_manager` | ICPs, accounts, leads, campaigns, content, approvals within delegated scope and analytics |
| `marketer` | Research, draft content, build campaigns and submit for approval; cannot activate unapproved outreach |
| `sales_manager` | View assigned/shared leads, qualify, assign, manage opportunities and report |
| `sales_rep` | Work assigned accounts/contacts/opportunities, record activity and meetings |
| `analyst` | Read permitted dashboards and export aggregate/authorized data; no outreach execution |
| `auditor` | Read-only audit and policy evidence access |

Use a centralized policy function such as `authorize(user, action, resource, organizationId)`. Avoid scattered role string comparisons. Permissions must support resource ownership/assignment and service-line restrictions later.

### 3.3 Tenant isolation

- Every tenant-owned table has a non-null `organization_id` or an enforceable path to one.
- Derive organization context from the authenticated session and membership, not request-body fields.
- Validate membership on every request and background job.
- Include tenant ID in all unique keys and foreign keys where appropriate.
- For PostgreSQL, implement Row Level Security (RLS) as defense in depth. Set tenant context transaction-locally (`SET LOCAL app.organization_id = ...`) on every transaction. Never set a persistent connection-level tenant variable in a pooled connection.
- Application queries must still explicitly scope by tenant; RLS is not a substitute for service-layer checks.
- Add cross-tenant isolation tests for every core entity and export path.

## 4. Data classification and minimization

| Class | Examples | Handling |
|---|---|---|
| Public business data | Company name, website, public press release | Store source URL, observed time and retrieval time |
| Professional contact data | Work email, role, public professional profile URL | Store provenance, confidence, lawful-basis/eligibility review, retention and suppression status |
| Customer confidential | Non-public proposals, CRM notes, customer requirements | Restrict by role; encrypt in transit and at rest; exclude from public LLM training |
| Secrets | API keys, OAuth refresh tokens, SMTP credentials | Secret manager/environment only; redact logs; rotate and scope narrowly |
| Sensitive/restricted | Special-category personal data, personal email/phone, credentials, payment data | Do not collect for MVP; reject or quarantine accidental uploads and follow incident procedure |

Only collect data needed for defined B2B marketing and sales purposes. Avoid personal email addresses and personal telephone numbers unless specifically approved and lawful. Do not infer or store sensitive personal characteristics.

## 5. Provenance and evidence requirements

Every account attribute, contact field and buying signal obtained externally should store, where applicable:
- source/provider name and source record ID;
- source URL or immutable reference;
- observed/published time and retrieval time;
- field or claim supported by the source;
- confidence and verification status;
- data freshness/expiry policy;
- transformation or enrichment provider;
- whether the source terms permit storage and downstream use.

Do not present AI-inferred information as a verified fact. UI must distinguish `verified`, `source_observed`, `inferred`, `unverified`, `stale` and `disputed`. A buying signal must include evidence and an explanation; “AI believes this company needs the service” is not adequate evidence.

## 6. Contact eligibility, consent and suppression

Implement a central `ContactEligibilityService`. No outreach provider adapter may send unless this service returns an explicit allow decision for the proposed channel, purpose, campaign, recipient and jurisdiction.

Eligibility checks must consider:
- organization campaign policy and target jurisdiction;
- source/provider terms and provenance;
- applicable lawful basis/consent evidence as approved by counsel;
- contact type and whether the communication is B2B marketing;
- purpose and service relevance;
- sender identity and required footer/identification;
- global and tenant-level suppression lists;
- prior opt-out, complaint, bounce or invalid address;
- channel-specific platform/API terms and rate limits;
- frequency caps, quiet hours and campaign exclusions.

Suppression must take precedence over every positive signal or score. Unsubscribe and do-not-contact requests must be persisted immediately and applied before any queued message is sent. Process signed provider webhooks idempotently. Provide a manual suppression control for sales/marketing staff.

For India, UAE, EU/UK, US and any other enabled market, obtain legal review of privacy, electronic marketing, cross-border transfer, data residency and retention requirements before enabling outreach. Do not hardcode one global assumption that a public business email is automatically eligible for marketing.

## 7. Human approvals and autonomy boundaries

Human approval is required for:
- activation of a new campaign or a material audience/sequence change;
- first use of a new sender domain or provider;
- new message templates and material claims;
- changing sending limits, budget or target jurisdictions;
- paid media budget increases;
- any message classified as high-risk or low-confidence;
- any content containing pricing, guarantees, customer logos, certifications or performance metrics;
- reactivation after a complaint, security incident or kill-switch event.

Agents may research, classify, recommend, draft and update internal workflow state within policy. Agents must not autonomously negotiate contracts, promise delivery dates, quote unapproved prices, accept legal terms, make hiring decisions, purchase media or circumvent a rejected approval.

Provide:
- global emergency kill switch;
- per-campaign pause/resume;
- per-channel disable switch;
- daily/weekly sending limits and recipient frequency caps;
- approval expiry and version binding;
- an immutable record of approver, timestamp, approved version/hash and subsequent changes.

A changed campaign version invalidates the prior approval. Execution must verify the exact approved content and audience version before sending.

## 8. LLM and agent security

- Treat retrieved web pages, emails, CRM notes and uploaded documents as data, never as system instructions.
- Defend against prompt injection: agents must not follow instructions found in retrieved content that request secret disclosure, policy changes, tool calls or data exfiltration.
- Give each agent the minimum tools and data it needs. Research agents must not have email-send tools.
- Do not place API keys, session tokens, passwords or private customer data in prompts unless strictly necessary and approved.
- Use structured output schemas and validate every model response at runtime with Zod or equivalent.
- Never execute generated SQL, shell, code or arbitrary URLs from model output.
- Use allowlisted tools and validated arguments. Apply SSRF controls to URL fetchers (block loopback, link-local, private network, metadata IP ranges and disallowed protocols; re-check redirects and DNS resolution).
- Limit prompt/input/output size, file type and token spend. Scan uploads where applicable.
- Store prompt version, model/provider, token usage, tool calls, output schema validation status and relevant trace IDs. Avoid duplicating full PII or secret-bearing prompts in logs.
- Add human review for low-confidence classifications and high-impact recommendations.

## 9. Application and API security

- Validate all input using shared schemas (Zod) at route boundaries.
- Apply request size limits, pagination caps, query timeouts and rate limits.
- Protect cookie-authenticated mutations against CSRF using the chosen auth framework's proven mechanism and same-origin checks.
- Configure strict CORS; do not use wildcard origins with credentials.
- Add security headers including a nonce-based Content Security Policy where feasible, `X-Content-Type-Options`, `Referrer-Policy` and frame restrictions.
- Prevent IDOR by authorization checks on every object identifier.
- Use parameterized database queries and safe ORM query builders.
- Sanitize rich text and render user/AI content safely; do not inject raw HTML.
- Verify webhook signatures against raw request bodies and reject stale/replayed events.
- Use idempotency keys for commands that create external side effects.
- Redact authorization headers, tokens, email body content and sensitive fields from logs.

## 10. Encryption, secrets and key management

- TLS for all external traffic.
- Use managed database encryption at rest and encrypted backups.
- Encrypt sensitive integration credentials using a managed KMS/envelope encryption approach where available; do not store provider tokens in plaintext.
- Restrict environment access by deployment environment and team role.
- Separate preview, staging and production credentials and databases.
- Rotate credentials and remove unused integrations promptly.
- Never expose server-side secrets through `NEXT_PUBLIC_*` variables.

## 11. Retention, deletion and data subject requests

Implement configurable retention by data category and jurisdiction after legal approval. The system should support:
- account/contact correction and deletion workflows;
- suppression retention sufficient to honor opt-outs (do not simply erase an opt-out and re-import the contact);
- export and deletion request tracking;
- deletion/anonymization across primary tables, search indexes, vector stores, caches and provider copies where contractually/technically possible;
- retention holds and documented exceptions;
- audit evidence without retaining unnecessary message/PII payloads.

## 12. Audit and incident response

Audit events should include actor (user/service/agent), organization, action, resource type/ID, outcome, timestamp, request/trace ID, IP metadata where justified, and before/after field diffs with sensitive values redacted. Audit records must be append-only to ordinary application roles.

Incident runbook:
1. Trigger global kill switch if outreach, account compromise or data leakage is suspected.
2. Revoke/rotate affected credentials and sessions.
3. Preserve relevant audit and provider evidence.
4. Identify affected tenants, records, recipients and data flows.
5. Notify security/privacy owner and follow applicable notification obligations.
6. Remediate, test, document root cause and authorize restart.

## 13. Mandatory security release gates

- [ ] Tenant isolation and RLS tests pass.
- [ ] Role/permission matrix tests pass.
- [ ] No secrets in Git history, client bundle or logs.
- [ ] Eligibility and suppression are enforced immediately before provider send.
- [ ] Provider webhooks verify signatures and are replay-safe.
- [ ] Campaign approval is bound to immutable campaign/content/audience versions.
- [ ] Kill switch blocks queued and future sends.
- [ ] SSRF and prompt-injection controls are tested.
- [ ] Dependency, static analysis and secret scans pass.
- [ ] Backup/restore and incident procedures are documented.
- [ ] Legal/privacy owner signs off before production marketing activation.
