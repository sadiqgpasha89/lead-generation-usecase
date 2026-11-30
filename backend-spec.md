# Backend Implementation Specification

## 1. API/domain rules
- Use Next.js Route Handlers under `/api/v1`; webhooks under `/api/webhooks/{provider}`.
- Keep domain logic in `src/modules/**`; routes authenticate, validate, invoke use case and return standard response.
- Use transactions for atomic state transitions.
- Long-running operations start durable workflow and return HTTP 202 with run ID.
- Use cursor pagination and allowlisted filters.

## 2. Standard response envelope

Success: `{ "data": {}, "meta": { "requestId": "req_..." } }`

Paginated: `{ "data": [], "page": { "nextCursor": null, "hasMore": false }, "meta": { "requestId": "req_..." } }`

Error: `{ "error": { "code": "VALIDATION_ERROR", "message": "Request could not be processed.", "details": [], "requestId": "req_..." } }`

Never return stack traces, SQL details, raw provider errors or secrets.

## 3. Core domain services

- **OrganizationContextService:** resolve user, organization membership and permissions; reject missing/invalid context.
- **AccountService:** create/update, normalize domain, dedupe/merge with audit, classify, list/filter and apply data restrictions.
- **ContactService:** create/update, associate account, track provenance/verification and restrictions.
- **ResearchService:** collect via providers, persist evidence, validate metadata, synthesize facts referencing evidence IDs.
- **SignalService:** ingest/dedupe, classify, recency/strength, review, reject and expire.
- **ScoringService:** pure deterministic function; input ICP version, account facts, relevant signals, persona fit, data confidence and engagement; output total, dimensions, explanation, version and evidence IDs.
- **CampaignService:** draft/edit, snapshot audience, approval version, lifecycle transitions, pause/cancel and state report. Approval hash binds material config.
- **EligibilityService:** evaluate approval, recipient eligibility, suppression, region policy, sender, quiet hours, caps and kill switch; fail closed when required inputs are unknown.
- **ContentService:** retrieve approved KB, generate structured draft, validate claims, store revisions and manage approvals.
- **OutreachService:** create send intent with idempotency key, run policy check, dispatch adapter and persist provider state.
- **WebhookService:** verify signature, dedupe event, normalize and update relevant state.
- **ReplyService:** store minimal normalized reply, classify, enforce unsubscribe/complaint rules and prepare handoff.
- **SalesService:** create/accept MQL, create opportunity/meeting or sync CRM, map external IDs and resolve conflicts.
- **AnalyticsService:** aggregate fixed metrics and documented attribution; never accept arbitrary SQL from client.

## 4. Durable workflows

Implement: `discoverAccountsWorkflow`, `researchAccountWorkflow`, `enrichContactsWorkflow`, `monitorBuyingSignalsWorkflow`, `scoreAccountWorkflow`, `prepareCampaignWorkflow`, `generateCampaignContentWorkflow`, `campaignApprovalWorkflow`, `executeOutreachSequenceWorkflow`, `processProviderWebhookWorkflow`, `classifyReplyWorkflow`, `salesHandoffWorkflow`, `syncCrmWorkflow`, and analytics refresh if needed.

Workflow definitions are versioned. External effects occur in idempotent steps. Persist business state in PostgreSQL; do not rely only on workflow memory.

## 5. Idempotency
Stable keys for every side effect:
- Email: organization + campaign version + sequence step + contact + send window.
- CRM: organization + internal object ID + integration connection.
- Webhook: provider + provider event ID.
- Import row: import job + normalized source record/hash.

Enforce uniqueness in database. Repeat execution returns original result. Never create a random idempotency key inside retryable code.

## 6. Retries and failure
- Retry network timeouts, 429s (honor `Retry-After`) and transient 5xx using bounded exponential backoff with jitter.
- Do not retry auth/validation errors, blocked contacts, suppression or policy denial.
- Apply per-provider concurrency and circuit breaker.
- Repeated failure enters visible failed/dead-letter state for review.
- Provider failure must not silently advance a sequence.

## 7. Import/export
- CSV size/row limits; schema validation, preview, field mapping and duplicate report.
- Process large imports asynchronously.
- Store original file only if needed, in private storage with retention.
- Show inserted/updated/duplicate/rejected counts and row errors.
- Sanitize imported text and prevent CSV formula injection on exports.

## 8. Security
- Auth + membership + permission checks on every use case.
- CSRF controls for cookie-auth mutations where applicable.
- Rate limit expensive/public endpoints.
- Verify webhooks using raw payload and provider-specific signature.
- Prevent SSRF if URL fetch exists; prefer provider APIs and block private/link-local destinations.
- LLM outputs cannot choose arbitrary callback URLs, tools or SQL.
- Server-only secrets; serverless-compatible DB pooling; transaction-local tenant context for RLS.
- Redact personal data/secrets in logs.

## 9. Operational endpoints
- `GET /api/health` — liveness only, no secret details.
- `GET /api/ready` — readiness with careful dependency semantics.
- `GET /api/v1/agent-runs/:id` — authorized run status.
- `POST /api/v1/agent-runs/:id/cancel` — safe cancellation request.
- `POST /api/v1/system/outbound/pause` — restricted global kill switch.
- `POST /api/v1/system/outbound/resume` — elevated permission and reason required.
