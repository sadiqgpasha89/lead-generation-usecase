# Frontend Implementation Specification

## 1. Experience principles

Build an enterprise B2B application that is information-rich but approachable. Evidence/provenance must be visible beside recommendations. High-risk actions require explicit confirmation. Inferences must not look verified. Empty state says “No data yet”; demo mode has a persistent, visible banner. Desktop-first data workflows must remain usable on tablets/mobile. Design for keyboard navigation, visible focus, semantic landmarks, contrast and screen-reader labels.

## 2. Route map

```text
/login
/invite/[token]
/app/overview
/app/market-intelligence
/app/icp
/app/icp/[id]
/app/accounts
/app/accounts/[id]
/app/contacts
/app/contacts/[id]
/app/signals
/app/signals/[id]
/app/leads
/app/leads/[id]
/app/campaigns
/app/campaigns/new
/app/campaigns/[id]
/app/content
/app/content/[id]
/app/approvals
/app/outreach
/app/outreach/[campaignId]
/app/agents
/app/agents/runs/[runId]
/app/sales/pipeline
/app/sales/opportunities/[id]
/app/meetings
/app/analytics
/app/knowledge-base
/app/integrations
/app/settings/organization
/app/settings/users
/app/settings/policies
/app/settings/audit
```

## 3. Global shell

- Collapsible left nav: Overview, Intelligence, Campaigns, Sales, Operations, Admin.
- Top bar: organization switcher, global search, approval/notification count, help and user menu.
- Breadcrumbs and page titles with clear primary action.
- Persistent environment badge outside production.
- Persistent “Outbound paused” indicator when kill switch is active.
- Toasts supplement—not replace—visible critical workflow status.

## 4. Screen requirements

### Overview dashboard
Cards: discovered accounts, ICP-qualified accounts, verified contacts, active campaigns, positive replies, qualified meetings, pipeline (only if CRM/attribution data exists), provider/AI spend. Also show funnel, recent signals, approvals and agent health. Filters: date range, service line, market, campaign and owner. Show refresh timestamp and KPI definitions.

### Market Intelligence
Market/industry/service filters, saved searches, source-backed signals, account trend/opportunity hypotheses, source and freshness badges. “Create ICP” makes a draft only.

### ICP Builder
Wizard: service, geography, industry, company profile, personas, technology, signals, exclusions, score weights and review. Preview counts only after a real provider query. Saving changes creates version; running campaigns keep their immutable ICP version.

### Account Explorer
Columns: company/domain, industry, country, size band with provenance, service fit, score, signals, last researched, status and owner. Server-side filtering/sorting/pagination, saved views and permission-controlled audited CSV export.

### Account detail
Tabs: Summary (facts with source/confidence/freshness), Contacts, Signals, Service Fit, Campaign Activity, Opportunities and Notes/Tasks. Preserve conflicting sources; do not silently overwrite.

### Contact Explorer/detail
Display role, account, persona fit, source, confidence, verification, last checked, eligibility and suppression. Mask fields by role. Unknown eligibility must be explicit. Suppressed contacts cannot be added to campaign audience.

### Signals
List: category, account, event date, detected date, freshness, confidence, source and review state. Detail shows neutral summary, source link and clearly labelled opportunity hypothesis. Review decisions capture reason.

### Lead Workbench
Prioritized account/contact/opportunity work items with deterministic score and explanation. Filter by service, score, signal, region, owner, stage and eligibility. Do not duplicate master account/contact records to represent a lead.

### Campaign Studio
Steps: objective/service → market/ICP → audience preview/exclusions → proposition/evidence → channel/sequence → content → compliance/eligibility → approval → schedule/activate. Audience previews are estimates until final pre-send check. Approval snapshot binds content, audience criteria/snapshot, sender, channel, schedule, policy and limits. Material changes invalidate approval.

### Content Studio
Editor for content type, service, persona, tone, CTA and approved source assets. Side panel lists factual claims and sources. Flag unsupported claims. Track revisions and approval. No direct publish bypass.

### Approvals
Queue shows item, requester, date, audience size, risk flags, preview, evidence, eligibility summary and requested permission. Approver may approve/reject/request changes. Capture approver, time, immutable version hash and reason. Enforce self-approval rule if configured.

### Outreach
Show sequences, scheduled actions, provider status, replies, bounces, opt-outs and paused recipients. Actions: pause campaign/contact, retry eligible transient failures, export metrics. No “force send” bypass.

### Agent Control Center
Runs by workflow/agent/state/campaign/initiator. Step timeline with redacted input/output summaries, provider/model, prompt version, duration, cost and retry count. Show side effects already completed. Cancellation only stops future work where possible. Admin/compliance-only global kill switch with reason. Never expose chain-of-thought.

### Sales pipeline and meetings
Configurable MQL/SAL/SQL/opportunity board/list. Show account/contact, service, owner, campaign, amount (optional), expected close and next activity. Capture accept/reject reason. Meetings show timezone, attendee status and provider event link. Sales brief links to evidence and outreach history.

### Analytics
Funnel from account discovery to opportunity, conversion by service/market/industry/source/campaign/owner, contact quality, signal acceptance, delivery/reply/opt-out/bounce, cost per account/lead/meeting and ROI with disclosed attribution. Metrics include denominator/date range/timezone.

### Settings/Integrations
Users, roles, service catalogue, markets, score policy, approved claims, suppression, retention, budgets, providers and webhook health. Secrets are write-only after initial entry; provide rotation/revoke. Test connection gives redacted diagnostics.

## 5. Shared components

`DataTable`, `FilterBar`, `SavedViewPicker`, `ScoreBadge`, `EvidenceList`, `SourceLink`, `FreshnessBadge`, `ConfidenceLabel`, `ServiceLineTag`, `EligibilityStatus`, `SuppressionStatus`, `WorkflowStatus`, `ApprovalCard`, `RunTimeline`, `EmptyState`, `ErrorState`, `ConfirmDialog`, `SensitiveValue`, `MetricCard`, `DateRangePicker`, `CSVExportDialog`.

## 6. Data fetching and UI state

- Server Components for page reads where practical.
- Route Handlers for mutations and async job creation.
- Typed fetch client; no secrets/provider tokens in client.
- Distinguish loading, empty, stale, partial, error and permission denied.
- Optimistic updates only for low-risk edits; reconcile with server result.
- Long-running jobs return run ID; UI follows status through bounded polling or supported realtime.
- Pause/cancel UI must explain whether action is accepted and which in-flight side effects may finish.

## 7. Accessibility
Keyboard-operable menus/dialogs/tables/filters, visible focus, focus restoration, proper labels/errors/help text, no color-only status encoding and responsive Playwright journeys.
