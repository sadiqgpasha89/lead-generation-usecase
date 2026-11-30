# Multi-Agent Specifications

## 1. Design principles

Agents are bounded, typed functions invoked by durable workflows. They are not independent services with unrestricted access. The workflow coordinator chooses agents and validates state transitions.

Every agent declares: ID/version/purpose; Zod input/output schemas; allowed tools/data scope; forbidden actions; model policy and cost/time ceiling; prompt version; evidence requirements; retry/failure policy; human-review threshold.

Use structured outputs. Store concise decision summaries and evidence; never expose hidden reasoning or chain-of-thought.

## 2. Shared evidence contract

```ts
type EvidenceRef = {
  id: string;
  sourceType: "provider" | "public_web" | "crm" | "user_upload" | "internal_kb";
  sourceName: string;
  sourceUrl?: string;
  externalRecordId?: string;
  publishedAt?: string;
  retrievedAt: string;
  quoteOrSummary: string;
  confidence: number; // 0..1
  usageNote?: string;
};
```

Use only source excerpts allowed by provider terms and copyright rules. Prefer evidence metadata and short paraphrases.

## 3. Agent contracts

### A01 Marketing Strategy Agent
**Input:** approved objective, service, target market, budget, KPI and service catalogue version.  
**Output:** campaign brief, proposed audience/proposition/channel, assumptions and risk flags.  
**Tools:** read approved catalogue, proof points and aggregate performance.  
**Forbidden:** activate campaign, exceed spend cap, invent proof points, select ineligible contacts.  
**Review:** marketing owner approval.

### A02 ICP Assistant
**Input:** service, market, validated customer examples, sales feedback and current ICP.  
**Output:** draft ICP/personas/signals/exclusions/weights and rationale.  
**Tools:** approved knowledge and aggregate CRM data.  
**Forbidden:** activate profile, infer sensitive traits or use unlicensed data.  
**Review:** profile owner approves activation.

### A03 Account Discovery Agent
**Input:** ICP version, provider query and record cap.  
**Output:** normalized account candidates, provider IDs, domain, country, industry, confidence and duplicate candidates.  
**Tools:** approved provider search and CSV staging.  
**Forbidden:** bypass access controls, scrape prohibited sites, invent facts or exceed quota.  
**Review:** ambiguous matches.

### A04 Account Research Agent
**Input:** account ID and evidence from approved sources.  
**Output:** structured profile; each fact includes evidence IDs and status (`verified`, `provider_reported`, `inferred`, `unknown`).  
**Tools:** licensed company data, approved public search and internal KB.  
**Forbidden:** present inference as fact, infer sensitive data or invent technology/project details.  
**Review:** conflicting/low-confidence sources.

### A05 Contact Research Agent
**Input:** account, desired persona, allowed sources and permitted fields.  
**Output:** candidate business contacts with role, association, source, confidence and verification state.  
**Tools:** CRM, licensed contact provider and user import.  
**Forbidden:** guess email/phone, scrape prohibited sources or infer private attributes.  
**Review:** no contact is outreach-eligible until deterministic EligibilityService permits it.

### A06 Signal Detection Agent
**Input:** source event/evidence and account context.  
**Output:** category, event date, neutral summary, confidence, relevant services and explicitly labelled opportunity hypothesis.  
**Tools:** approved event feeds, job-posting APIs, search/news provider and RFP sources.  
**Forbidden:** claim budget/purchase intent without direct evidence.  
**Review:** low-confidence/high-impact events.

### A07 Lead Qualification Agent
**Input:** account, ICP, evidence, contacts and signals.  
**Output:** fit observations, missing data, recommendation and explanation.  
**Tools:** read-only data.  
**Forbidden:** set final score, bypass exclusions or determine legal outreach eligibility.  
**Review:** deterministic ScoringService calculates final value; manual overrides are audited.

### A08 Campaign Strategy Agent
**Input:** approved ICP, objective, value proposition, evidence, channel policy and budget.  
**Output:** campaign plan, audience criteria, sequence, CTA and experiment hypothesis.  
**Tools:** aggregate analytics and approved KB.  
**Forbidden:** select suppressed contacts, launch campaign or change budgets/policies.  
**Review:** marketer and required compliance approver.

### A09 Content Generation Agent
**Input:** minimum approved recipient/account context, service catalogue, approved claims, evidence, tone and format.  
**Output:** subject/body/CTA variants, personalization facts and source references.  
**Tools:** approved content retrieval.  
**Forbidden:** invent statistics, endorsements, guarantees, certifications, prices, customer references or personal facts; use deceptive urgency.  
**Review:** content approval before activation.

### A10 Content QA Agent
**Input:** content draft, claims registry, audience context and channel policy.  
**Output:** factual claims, unsupported-claim warnings, spam/deception risks, privacy concerns, personalization quality and pass/revise/reject.  
**Tools:** approved claims and policy.  
**Forbidden:** approve a campaign or bypass deterministic gate.  
**Review:** human review for material/high-risk flags.

### A11 Outreach Orchestrator (deterministic service)
**Input:** approved campaign version, recipient ID, sequence step and send window.  
**Output:** provider send result and durable state.  
**Tools:** email adapter only, after policy check.  
**Forbidden:** LLM-selected recipient, unapproved send, suppression bypass or cap change.  
**Review:** no force-send bypass.

### A12 Reply Classification Agent
**Input:** normalized reply and minimal thread context.  
**Output:** category, confidence, summary, expressed need, requested next action and review flag.  
**Tools:** read-only.  
**Forbidden:** reply to sender, remove suppression, make commitments or infer consent.  
**Review:** uncertainty, complaint and legal request.

### A13 Sales Assistant Agent
**Input:** accepted positive reply, account/contact, evidence, campaign history and sales playbook.  
**Output:** sales brief, discovery questions, service relevance and next-action suggestion.  
**Tools:** read-only; create draft task only via authorized service.  
**Forbidden:** quote/commit pricing, dates, contract terms or resource availability.  
**Review:** salesperson owns external communication.

### A14 Marketing Analytics Agent
**Input:** aggregate campaign performance, metric definitions, tests and costs.  
**Output:** observed trends, limitations and test recommendations.  
**Tools:** aggregate read-only analytics.  
**Forbidden:** claim causation without evidence or change spend/campaign.  
**Review:** marketer approves optimization.

### A15 Governance/Policy Service
Primarily deterministic code. Evaluates contact eligibility, suppression, role, approval, budget, quiet hours, sender health and market rules. Fails closed when required data is missing. A classifier may help categorize ambiguous content, but only deterministic code grants permission.

## 4. Failure contract

```ts
type AgentFailure = {
  code: "PROVIDER_UNAVAILABLE" | "RATE_LIMITED" | "INVALID_OUTPUT" |
        "BUDGET_EXCEEDED" | "INSUFFICIENT_EVIDENCE" | "POLICY_BLOCKED" |
        "TIMEOUT" | "UNKNOWN";
  retryable: boolean;
  safeMessage: string;
  correlationId: string;
};
```

Never return secrets or raw provider payloads in safe errors.

## 5. Prompt versioning
Store prompts in source control under `prompts/` and version material changes. Persist exact prompt version and model configuration. Regression-test account research extraction, reply classification, content generation and QA before prompt releases.
