# Proof of concept plan (proposal draft)

Draft for discussion. Durations are planning estimates; no pricing or outcome is committed.

## Objective
Show, on one service line and one or two markets, that evidence-backed account selection and supervised outreach save
research effort and produce sales conversations that sales accepts.

## Scope
- One service line, up to two markets, one approved account source (CSV or one licensed provider).
- Up to a few hundred accounts; email only; low, capped volume; every campaign approved by a named person.
- Out of scope: social automation, scraping, paid media, autonomous negotiation, multiple CRMs.

## Phases
| Weeks | Work | Exit |
|---|---|---|
| 1 | Discovery: services, claims, ICP, markets, success measures, legal owner | Signed scope and baseline definition |
| 2–3 | Deploy private preview, load real accounts, research and signal review. **No sending** | Client accepts account relevance |
| 3–5 | Email provider adapter, sending domain, sandbox tests, legal sign-off | All launch gates passed |
| 6–8 | Controlled pilot to approved recipients, weekly review | Pilot report |

If the legal or provider gates are not met, the pilot ends after account intelligence, with campaigns prepared but unsent.

## Measures (baseline first, no promised targets)
Account relevance accepted by reviewers; signal acceptance rate; verified contact share; research time per account
(manual versus assisted); delivery, bounce, opt-out and complaint rates; positive reply rate; meetings accepted by
sales; AI and provider cost per researched account.

## Needed from the client
Named business, marketing, sales and legal owners; approved service facts and claims; target markets and exclusions;
customer, competitor and suppression lists; data and email vendor choice with contracts; DNS access for the sending
domain; CRM decision; hosting and AI data-processing approval.

## Ready today versus to be built
| Ready in the demo | To build for the pilot |
|---|---|
| ICP, accounts, signals, scoring, leads | Chosen data provider adapter |
| Content drafting, QA, approvals | Live AI model validation and prompt evaluation |
| Eligibility, suppression, kill switch, audit | Production email adapter and provider webhooks |
| Reply classification, sales handoff, analytics | CRM and calendar integration (if approved) |
| Multi-user roles and tenant isolation | Hosted deployment, monitoring, backups, SSO/MFA |

## Main risks
Weak or unlicensed data; sender reputation; jurisdictional rules; unvalidated claims; low volume making results
inconclusive; sales capacity to follow up.
