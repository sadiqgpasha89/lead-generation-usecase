# Demo script (about 20 minutes)

## Before the meeting
Run `npm run demo` (fresh data), open http://localhost:3000, and keep `DEMO_PASSWORD` from `.env.local` handy.
Use one normal window (marketing manager) and one private window (owner) to avoid signing in and out.

**Say first:** every company, person, signal and result is fictional; email is simulated; the offline model is used, so
text is template-like. The service descriptions are drafts that the client must validate.

## Story: from market signal to sales conversation
| # | Screen | Do | Point to make |
|---|---|---|---|
| 1 | Overview | Walk the funnel; open "Metric definitions" | Numbers come only from records; missing data says "Unavailable" |
| 2 | Market Intelligence | Filter by industry | Signals are reasons to investigate; hypotheses are labelled unverified |
| 3 | ICP Builder → a profile | Show targeting, weights totalling 100, versions | The client controls the targeting |
| 4 | Accounts → Harbourlight Logistics | "Run research", then show facts and sources | Each fact cites a source or is marked inference |
| 5 | Signals (filter: Pending review) | Open one, Accept with a reason | A person decides; only accepted signals score |
| 6 | Leads → top lead | Show points per dimension | Rules compute the score; AI cannot change it |
| 7 | Contacts | Open one "Not eligible" contact | Unknown lawful basis means no outreach |
| 8 | Content Studio | Generate a draft (service: Data & Analytics). Then edit it to add "We guarantee 40% savings" | QA blocks guarantees and unapproved metrics |
| 9 | Approvals | Open recipients and exclusions, Approve with a reason | Approval is tied to this exact version; requesters cannot self-approve |
| 10 | That campaign | Activate, then "Outreach activity" | Each send is re-checked; open "View email" to show the unsubscribe footer |
| 11 | Same page | "Simulate event" → reply "Can we schedule a call next week?" | Goes through the same signed webhook path a provider would use |
| 12 | Same page, another message | Simulate "Please unsubscribe me" | Opt-out is applied by rule, before any AI |
| 13 | Sales Pipeline → new opportunity | Show brief, move to Sales accepted, set a value, schedule a meeting | No invented budget or timing; pipeline shows only entered values |
| 14 | Analytics | Funnel and definitions, Export CSV | Measurable, with stated limits |
| 15 | Header | "Pause outbound" with a reason | One switch stops queued and future sends |
| 16 | Audit Logs (owner window) | Show approve, send, suppress, pause. Resume outbound | Everything is traceable; only owner or admin can resume |

Follow-up emails: on "Analytics modernisation" → Outreach activity → "Process due messages" (due three demo-minutes
after seeding). Recipients who replied or opted out are skipped.

## Likely questions
| Question | Honest answer |
|---|---|
| Is this using our data or real prospects? | No. Fictional data. A pilot needs your CSV or a licensed provider |
| Which CRM and email tool does it work with? | None yet. Adapters are designed; we build the one you choose |
| Does it scrape LinkedIn? | No, by design |
| Can it send without approval? | No. There is no force-send path |
| What results will we get? | We do not promise volumes before a baseline pilot |
| Is it production ready? | It is a working proof of concept. The gaps are listed in the POC plan |

## If something goes wrong
Stop the server, run `npm run db:reset`, then `npm run start`.
