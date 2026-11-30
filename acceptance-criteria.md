# Product Acceptance Criteria

This file turns the project scope into verifiable outcomes. Claude must convert these into automated tests where practical and link each implemented requirement to test coverage.

## A. Identity, workspace and roles

- A user can authenticate and see only organizations for which they have active membership.
- An organization owner/admin can invite, deactivate and change members according to role policy.
- Every protected API verifies authorization server-side.
- Cross-tenant record IDs never reveal the existence or content of another organization's records.
- Role capabilities match `security-compliance.md`.

## B. Service catalogue and ICP

- Admin can create/edit/archive a service offering with name, description, value propositions, supported industries, personas, geographies, proof points and campaign restrictions.
- Marketing manager can create an ICP with industry, employee/revenue band, geography, technology context, persona, buying signals and exclusions.
- ICP changes create versions; an active campaign records the exact ICP version used.
- The UI identifies missing ICP fields and blocks campaign submission if mandatory targeting or compliance fields are incomplete.

## C. Account and contact intelligence

- Account discovery/import stores company identity, source, observed time, retrieved time and provider reference.
- Deduplication uses normalized domain and provider identifiers plus reviewable fuzzy matching; it must not silently merge conflicting companies.
- One account can be associated with multiple service opportunities/campaigns.
- Contacts are separate records and may be connected to multiple accounts only where evidence supports the association.
- Contact fields show source/provenance and freshness.
- The system distinguishes verified, observed, inferred, stale and disputed values.
- Personal email/phone collection is disabled by default for MVP.

## D. Buying signals

- Each signal has a type, account, source evidence, observed/published date, detection date, confidence, status, service relevance and expiry.
- Signals without evidence cannot be marked verified.
- Inferred opportunity hypotheses are labeled as hypotheses.
- Stale signals no longer contribute full intent points; expired/invalid evidence is excluded from active scoring.
- User can dispute, dismiss or confirm a signal with audit history.

## E. Lead scoring

- Default score weights total 100 and are configurable only by authorized roles.
- Scoring is deterministic for a given input and score-model version.
- Score includes per-dimension points, source references, calculation time and explanation.
- Missing data does not receive full points; scoring confidence is displayed separately from score.
- Suppressed/ineligible contacts cannot be activated for outreach regardless of score.
- Score thresholds are recommendations and do not automatically prove purchase intent.

## F. Campaign and content

- User can select one service offering, an ICP version and target audience.
- Content generation uses approved company context, service facts, proof points and brand voice.
- Generated claims must be traceable to approved sources or flagged for review.
- User can edit message variants and configure sequence steps, send windows and exclusions.
- Campaign submission produces an immutable version or version hash.
- Approval records identify approver, exact version, timestamp and decision.
- Any material change to content, audience, sender, channel, schedule, budget or jurisdiction invalidates the approval.
- A campaign cannot activate without the required approval.

## G. Outreach and suppression

- Before dispatch, the system checks campaign approval, global kill switch, campaign state, recipient eligibility, suppression, frequency cap, sender status and provider rate limit.
- The dispatcher is idempotent and records provider message ID and delivery state.
- Duplicate workflow/queue delivery does not produce duplicate messages.
- Unsubscribe, complaint, hard bounce and manual suppression are persisted and applied before subsequent sends.
- Queued messages for suppressed contacts are blocked at dispatch.
- Uncertain provider delivery is reconciled before retry; it is not blindly resent.
- All external outreach is disabled by default in local/preview environments.

## H. Reply intelligence and sales handoff

- Webhooks verify provider signatures and are replay-safe.
- Replies are stored with provider reference and campaign/contact relationship.
- Classification includes intent, confidence, rationale and evidence spans/metadata.
- Low-confidence or ambiguous replies route to human review.
- Positive interest creates a sales handoff task with account, contact, campaign, evidence and recommended next step.
- The system does not fabricate budget, purchase authority, need, timing or opportunity value.
- Existing CRM entities are matched before creating new records.

## I. Agent control and observability

- Admin can view agent run state, workflow ID, start/end time, status, prompt/model version, token usage and normalized errors.
- Agent tools are role/capability scoped; a research agent cannot send email.
- Agent outputs are runtime schema-validated.
- Failed runs can be retried only using safe idempotency semantics.
- Human approval waits are durable and resumable.
- Global kill switch blocks all queued and future outreach.

## J. Analytics

- Dashboard measures discovered accounts, qualified accounts, eligible contacts, campaign delivery, positive replies, meetings, opportunities and attributable pipeline.
- Metrics definitions are documented and consistent across dashboard/export.
- Filters include date range, service offering, industry, region, campaign and owner where available.
- Cost and ROI are shown only when required cost/revenue inputs are captured; otherwise mark unavailable rather than invent a value.
- Exports enforce the same access and tenant rules as UI.

## K. Vercel production release

- `npm run build` (or selected package-manager equivalent) passes.
- Migrations apply in a controlled release process.
- The deployed application uses managed persistence; no local disk or in-memory state is relied upon for durable work.
- Workflow jobs survive function restarts and are observable.
- Preview cannot send real outbound marketing by default.
- Secrets are absent from client bundles, logs and Git.
- Monitoring, alerting, backup and recovery runbooks are validated.
- Production outreach stays disabled until business, legal/privacy and operations approvals are recorded.
