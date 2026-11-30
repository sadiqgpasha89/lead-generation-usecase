# KAN Growth Engine — Detailed Lead Generation & Autonomous Marketing Plan

**Document status:** Build specification / implementation source of truth  
**Version:** 1.0  
**Prepared:** 29 November 2026  
**Deployment target:** Vercel  
**Application pattern:** Next.js full-stack TypeScript application with durable workflows

---

## 1. Executive summary

KAN Growth Engine is a B2B lead generation, account intelligence, supervised autonomous marketing and sales handoff platform for a technology services and solutions business such as KAN Infocom.

The platform creates a connected growth loop:

1. Define target customer profiles for each service line.
2. Discover organizations matching those profiles from approved data sources.
3. Research accounts and collect source-backed evidence about their business, technology and potential needs.
4. Identify relevant business decision-makers through licensed or otherwise authorized sources.
5. Detect buying signals and explain why they may indicate an opportunity.
6. Calculate explainable account/contact scores using deterministic rules.
7. Generate service-specific, account-aware campaign content.
8. Enforce eligibility, consent/suppression, organization policy and human approval.
9. Execute authorized campaigns using approved providers and rate limits.
10. Classify replies and route positive interest to sales.
11. Create meetings and CRM activities, with attribution and outcome reporting.
12. Use verified outcomes to improve targeting and messaging recommendations.

The system uses **bounded autonomy**. It can research, recommend, draft, classify, schedule within approved limits and summarize. It cannot invent evidence, ignore opt-outs, initiate an unapproved campaign, negotiate terms, make contractual promises or bypass platform/provider rules.

## 2. Business context and assumptions

KAN Infocom's public website presents a multi-technology services and solutions business. The initial configurable service taxonomy is:

- Data & Analytics (confirm exact BI, analytics, reporting and platform scope with KAN).
- Staff Augmentation Services.
- Application Services.
- HR Tech Solution.
- Cloud Analytics.
- Business Solutions (confirm exact ERP/CRM/HRMS/AI/ML scope).

The draft taxonomy is in `seed-data/kan-service-catalogue.json`. KAN business owners must validate it before campaign use. Do not invent customer outcomes, certifications, partnerships, case studies, endorsements, service levels or commercial claims.

Initial target markets proposed for discovery are India and UAE. The platform must support EMEA, GCC, Europe, North America and additional markets through configuration. Never assume that all markets share the same privacy, electronic-marketing or data-transfer rules.

Candidate industries include financial services, insurance, logistics, manufacturing, pharmaceuticals, retail, technology and professional services. Prioritize based on KAN's delivery strengths, references, margins, available capacity and approved target-market strategy—not merely on theoretical market size.

### Assumptions requiring business validation

- Which services have the highest priority, margin and delivery capacity?
- Which industries and account sizes have the strongest real proof points?
- Which countries can KAN serve operationally and lawfully?
- Which CRM is authoritative?
- Which email domains and sending platforms are authorized?
- Which licensed company/contact data providers are contracted?
- Which customer stories, partner details and certifications are approved for public use?
- What precisely defines MQL, sales-accepted lead, SQL and opportunity for each service?
- Who owns each service line, territory and account segment?

Represent these as editable configuration, not hard-coded assumptions.

## 3. Business outcomes and KPIs

### Primary outcomes

- Increase relevant target accounts entering the sales pipeline.
- Improve the share of researched prospects with relevant, verified business contacts.
- Reduce manual account research and campaign preparation effort.
- Increase positive sales conversations and qualified meetings.
- Improve account-level visibility into potential needs across KAN service lines.
- Attribute meetings and pipeline contribution to campaigns and buying signals.

### KPI definitions

| KPI | Definition | Notes |
|---|---|---|
| Discovered accounts | Distinct accounts imported/discovered in a period | Deduplicate by normalized domain and legal name |
| ICP fit rate | Accounts meeting configured ICP filters / accounts evaluated | Store the ICP version used |
| Contact coverage | ICP-fit accounts with at least one relevant contact / ICP-fit accounts | Do not label missing contacts as low-quality leads |
| Verified contact rate | Contacts with provider-backed/domain-validated status / selected contacts | Separate identity verification from deliverability |
| Signal acceptance rate | Signals accepted by reviewers / signals reviewed | Measures relevance, not purchase-intent truth |
| Positive response rate | Positive/meeting-interest replies / delivered eligible messages | Keep denominator consistent |
| Meeting conversion | Qualified meetings attributed to campaign / campaign-engaged accounts or contacts | Account vs contact attribution must be explicit |
| MQL-to-SQL | Sales-accepted leads / MQLs | Sales leadership owns stage definitions |
| Cost per qualified lead | Attributed campaign + provider + AI cost / MQL or SQL count | Declare stage and cost categories |
| Pipeline contribution | Opportunity value attributed under a documented model | Attribution is not causation |
| AI cost per researched account | LLM/tool spend / successfully researched accounts | Include provider charges where measured |

Never ship placeholder metrics that appear to be live KAN performance. Empty state: “No data yet.” Demo mode must be visibly marked.

## 4. Personas and responsibilities

1. **Platform Administrator:** users, roles, integrations, policies, retention and system settings.
2. **Marketing Manager:** objectives, ICPs, campaigns, budget limits, approvals and channel plans.
3. **Growth Researcher / SDR:** accounts, contacts, signals, evidence and lead priority.
4. **Sales Representative:** accepts qualified leads, manages meetings and updates opportunities.
5. **Service Line Owner:** validates service descriptions, claims, proof points, personas and propositions.
6. **Compliance Reviewer:** privacy, consent/eligibility, suppression, provider usage and channel policy.
7. **Executive Viewer:** aggregate funnel, pipeline, campaign and cost performance with limited personal-data access.

Design multi-tenant foundations even if the first installation has one KAN workspace. Every business record must be scoped to an organization.

## 5. Service-specific ICP strategy

Create separate, versioned ICP profiles per service. Never use one generic “IT services” audience for all campaigns.

### 5.1 Data & Analytics / BI

Potential personas: CIO, CTO, Chief Data Officer, Head of Data, Head of BI, Analytics Director, Data Platform Lead, Finance Transformation Lead.

Candidate indicators:
- Publicly announced analytics/data modernization.
- Hiring for BI, analytics engineering, data engineering or reporting roles.
- Enterprise reporting consolidation or analytics transformation.
- Public RFP/procurement notices for BI/data services.
- Evidence of fragmented reporting platforms only where explicitly supported by a credible source.

Candidate propositions (require KAN approval): BI/analytics assessment, dashboard/report modernization, data integration/analytics engineering services, specialist delivery capacity.

### 5.2 Cloud Analytics

Potential personas: CIO, CTO, VP Engineering, Head of Cloud, Cloud Architect, Infrastructure Director, Data Platform Head.

Candidate indicators: cloud/platform engineering hiring, public migration/modernization announcements, data platform re-architecture, analytics migration and public cloud RFPs.

Candidate propositions: cloud analytics readiness review, migration planning, cloud data platform design and cloud cost/governance assessment. Do not claim cloud partner certification without approved evidence.

### 5.3 Staff Augmentation

Potential personas: CTO, CIO, Engineering Director, Delivery Head, Procurement Head, Talent Acquisition Director, Program Director.

Candidate indicators: multiple concurrent vacancies in target technology skills, project expansion, new product/program launch and delivery-center expansion.

Candidate propositions: specialist talent supply, project team augmentation and contract staffing—subject to verified geographies, screening process and delivery capacity.

### 5.4 Application Services

Potential personas: CIO, CTO, Application Director, Enterprise Architect, Head of Engineering, Digital Transformation Leader.

Candidate indicators: legacy modernization announcements, enterprise application consolidation, product engineering hiring, transformation programs and support/maintenance RFPs.

### 5.5 HR Tech Solution

Potential personas: CHRO, HR Director, HR Operations Head, Payroll Head, Workforce Management Head, CFO.

Candidate indicators: multi-location workforce growth, HR process digitization, payroll complexity and HRMS replacement/implementation projects. Validate product capabilities and compliance scope before marketing.

### 5.6 Business Solutions

Potential personas: CIO, COO, CFO, Enterprise Applications Head and Transformation Program Lead.

Candidate indicators: ERP/CRM transformation, workflow digitization, process consolidation and enterprise integration requirements.

### ICP fields

- Service line and profile version.
- Allowed/excluded markets and regions.
- Industry/sub-industry.
- Employee/revenue bands, only where sourced and reliable.
- Business model/account type.
- Required/optional technologies and acceptable evidence sources.
- Buyer personas and seniority.
- Signal categories and recency window.
- Exclusions: existing customers, competitors, partners, blocked accounts and restricted sectors.
- Score weights, qualification thresholds and data-confidence minimums.
- Approved proposition, CTA and proof-point references.

## 6. Functional scope

### 6.1 Market and account discovery

- Search/import accounts through approved APIs, CSV uploads and permitted sources.
- Normalize company name, domain, country, industry and provider IDs.
- Deduplicate exact domains and normalized legal names; send uncertain matches to human review.
- Store provider, source URL/reference, collection time, usage/license note and confidence.
- Support manual creation, exclusion and saved searches.

### 6.2 Account intelligence

- Build profile from sourced facts: overview, locations, industry, size bands, technology indicators, recent events and relevant initiatives.
- Attach evidence to each material fact with publication date, retrieval time and source URL/provider record ID.
- Label facts `verified`, `provider_reported`, `inferred` or `unknown`.
- Never present inference as fact. Preserve source conflicts.

### 6.3 Contact intelligence

- Find decision-makers through approved B2B providers, CRM, user import or publicly accessible business information where lawful.
- Store role/persona, seniority, account association, source, confidence, verification state and last checked time.
- Do not generate guessed email addresses as verified contacts.
- Implement correction, export, restriction and deletion processes.

### 6.4 Buying-signal intelligence

Signal types may include hiring, expansion, funding, technology modernization, cloud migration, procurement/RFP, leadership change, market entry and public transformation announcements.

Each signal must carry account ID; signal category; neutral summary; source evidence; publication/retrieval timestamps; strength/confidence; recency; potentially relevant service lines; explicit opportunity hypothesis; and review state (pending, accepted, rejected, dismissed, expired).

A signal is a reason to investigate, not proof of an active purchase, budget or procurement timeline.

### 6.5 Explainable lead scoring

Use deterministic, versioned calculation. Baseline 100-point model, configurable per service:

| Dimension | Points |
|---|---:|
| Service/ICP fit | 25 |
| Industry and account profile | 15 |
| Buying-signal strength and recency | 25 |
| Decision-maker relevance | 15 |
| Contact/source confidence | 10 |
| First-party engagement | 10 |
| **Total** | **100** |

Suggested labels: 80–100 Priority; 60–79 Qualified for review; 40–59 Nurture/monitor; below 40 Low priority. High score never overrides legal eligibility, suppression or required approval.

Persist dimension values, score, algorithm version, evidence IDs, calculation time and explanation. Recalculate when important inputs change.

### 6.6 Campaign planning and content

- Configure objective, service, audience, target market, channel, budget, time window and KPIs.
- Generate campaign brief and message variants.
- Select approved knowledge assets and proof points.
- Draft emails, landing pages, blog outlines, webinar invitations and organic social content.
- Run factual-claim and channel-policy QA.
- Keep content draft-only until an authorized reviewer approves.

### 6.7 Outreach execution

- Email only for the initial outbound MVP unless other channels have approved integrations and controls.
- Sequence timing supports business days, time zones, quiet hours and maximum attempts.
- Run eligibility immediately before every send.
- Enforce sender and campaign caps.
- Honor provider and internal suppression lists.
- Track sent, delivered, deferred, bounced, replied, unsubscribed and complained states where provider supports them.
- Stop sequence on reply, opt-out, hard bounce, complaint or manual stop.
- Stable idempotency key prevents duplicate sends.

### 6.8 Reply intelligence and sales handoff

Reply categories: positive interest, meeting request, referral, information request, objection, not interested, out-of-office, unsubscribe, complaint, wrong person and unknown.

- Preserve only the minimum content required under retention policy.
- Apply unsubscribe/complaint suppression deterministically before invoking an LLM.
- Route uncertain/high-risk replies to human review.
- For positive interest create an evidence-backed sales brief with account/contact context, campaign history and suggested discovery questions.
- Check duplicate CRM/account/contact/opportunity before creating a record.
- Sales can accept/reject MQL with reason.

## 7. Multi-agent architecture

Agents are bounded specialists controlled by a supervisor/workflow coordinator:

1. Marketing Strategy Agent.
2. ICP Assistant.
3. Account Discovery Agent.
4. Account Research Agent.
5. Contact Research Agent.
6. Buying Signal Detection Agent.
7. Lead Qualification Agent.
8. Campaign Strategy Agent.
9. Content Generation Agent.
10. Content QA Agent.
11. Outreach Orchestrator (deterministic service, not a free-running LLM).
12. Reply Classification Agent.
13. Sales Assistant Agent.
14. Marketing Analytics Agent.
15. Governance/Policy Service (deterministic authorization and eligibility).

See `agent-specifications.md` for contracts, tools and forbidden actions.

## 8. Frontend application modules

Overview; Market Intelligence; ICP Builder; Account Explorer/Detail; Contact Explorer/Detail; Buying Signals/Evidence Review; Lead Workbench; Campaign Studio; Content Studio/Knowledge Base; Outreach Sequences/Activity Timeline; Agent Control Center; Human Approvals; Sales Pipeline/Meetings; Analytics/Attribution; Integrations/Provider Health; Organization/Users/Roles/Policies/Audit Logs.

See `frontend-spec.md` for page behavior and route list.

## 9. Backend and deployment boundaries

Use a Next.js TypeScript full-stack monolith initially. It minimizes operational overhead and keeps UI, API and workflow contracts typed.

- Vercel Workflow SDK for durable multi-step work and approval waits; verify current SDK/API.
- Vercel Queues only where fan-out/buffering is useful; assume at-least-once delivery.
- Managed PostgreSQL via Vercel Marketplace (Neon suggested, not mandatory); no SQLite in production.
- Provider adapters for CRM, contact data, email, calendar and LLM.
- No arbitrary browser scraping or prohibited website access; prefer official APIs, licensed data and user uploads.
- Server-side secrets only.

See `architecture.md` and `deployment-vercel.md`.

## 10. MVP scope

### Included

- Single KAN workspace with multi-tenant foundations.
- Authentication, RBAC and audit logging.
- Editable service catalogue and ICP builder.
- India and UAE as configurable initial markets.
- Account discovery from one approved source or CSV; provider abstraction.
- Account research and evidence storage.
- Contact import/enrichment from one licensed source or CSV.
- Buying-signal capture from manual import and one approved source.
- Explainable lead scoring.
- Account/contact/lead management.
- Campaign builder, content generation and approvals.
- Mock email provider by default; production sender only after configuration and release gates.
- Reply classification via webhook/manual import.
- Sales handoff and basic opportunity/meeting management.
- Agent run logs, pause controls, cost tracking and errors.
- Funnel/campaign analytics.
- Vercel deployment pipeline, migrations and smoke tests.

### Excluded

- Unrestricted autonomous social engagement.
- LinkedIn scraping or automated connection/message bots.
- Autonomous ad spend changes.
- Autonomous negotiation, quotes, contracts or pricing.
- Unverified claims or AI-generated case studies.
- Complex cross-channel attribution without a defensible model.
- Multiple CRM integrations at once.
- Full multi-region data residency until specified.

## 11. Delivery phases

### Phase 0 — Discovery and design
Validate services, proof points, markets, ICPs, sales stages and KPIs; audit CRM/email/data contracts and website conversion; obtain privacy/legal review; choose providers and budget limits; approve UX and architecture.

**Exit:** signed requirements, service catalogue, ICP, approved sources, deployment decision and acceptance criteria.

### Phase 1 — Platform foundation
Next.js app, design system, auth, organizations, roles, PostgreSQL migrations, tenant isolation, account/contact CRUD, CSV import, dedupe, provenance, audit and initial dashboard.

**Exit:** secure authenticated application with reliable tenant-scoped CRUD.

### Phase 2 — Account and lead intelligence
ICP builder, provider adapter, one real discovery/enrichment source, research/evidence workflow, signals, deterministic scoring, lead workbench.

**Exit:** evidence-backed prioritized accounts.

### Phase 3 — Campaign preparation and content
Campaign brief, audience, approved knowledge, content generation/QA/revision, approvals and outbound eligibility checks.

**Exit:** campaign can be prepared and approved but not yet sent.

### Phase 4 — Supervised email execution
One production email provider, sender verification, rate controls, idempotent sends, sequence scheduling, webhook processing, opt-out handling, reply classification and sales handoff.

**Exit:** controlled pilot campaigns.

### Phase 5 — Sales and analytics
Selected CRM adapter, calendar integration, sales pipeline/briefing, funnel and costs, agent control center and provider health.

**Exit:** measurable marketing-to-sales feedback loop.

### Phase 6 — Scale and optimization
Additional service lines/markets/providers, organic social content, website conversion improvements, controlled experiments and increased autonomy based on evidence.

**Exit:** business-approved expansion.

## 12. Release gates before production outreach

- Tenant and role enforcement tested.
- Data source and allowed-use status recorded.
- Market/channel-specific contact eligibility approved by compliance/legal owner.
- Suppression checked at audience creation and immediately before each send.
- Sender identity/domain verified; email authentication configured.
- Campaign, audience, template and timing approved.
- Sender/campaign caps and quiet hours configured.
- Unsubscribe, bounce and complaint webhooks tested.
- Idempotency, campaign pause and global kill switch tested.
- Audit evidence visible; incident and rollback process documented.

## 13. Pilot measurement

Run a controlled pilot with one campaign per selected MVP service after KAN validates audience and offer. Measure account relevance, contact quality, positive reply rate, meeting conversion, sales acceptance, provider/AI cost and time saved. Do not promise lead or revenue volumes before baseline data exists.

## 14. Key risks and mitigations

| Risk | Mitigation |
|---|---|
| Poor account/contact data | Provenance, confidence, validation and correction |
| Weak ICP | Sales review and profile versioning |
| False buying intent | Hypothesis labels, evidence and review |
| Generic messaging | Service-specific ICPs and approved content assets |
| Unwanted outreach | Eligibility policy, suppression, approval and throttling |
| Provider outage | Adapter, retries, circuit breaker and manual fallback |
| Duplicate sends | Stable idempotency keys and database constraints |
| AI hallucination | Structured output, citations and deterministic checks |
| LLM spend growth | Per-run/org budgets, model routing and cost reporting |
| CRM conflicts | Field ownership map and conflict queue |
| Compliance uncertainty | Market-specific legal review before activation |

## 15. Definition of success

KAN can repeatedly identify and prioritize relevant accounts, inspect the evidence behind each opportunity hypothesis, prepare compliant service-specific campaigns, engage only approved eligible contacts, route genuine interest to sales, and measure which actions contribute to qualified meetings and pipeline. Every autonomous process remains inspectable, pausable and auditable.
