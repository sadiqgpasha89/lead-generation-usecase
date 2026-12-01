# Running on real data

The application has two modes. **Demo** uses invented companies on `.example` domains and simulated email. **Real** uses
no fictional data at all. Real mode works today without any vendor contract for company discovery, company research
and news signals; the rest needs your own data, accounts and approvals, as listed below.

## What is real today, and its limits
| Need | Real source now | Limits |
|---|---|---|
| Companies | **Wikidata** (CC0): name, website, country, industry and headcount where editors recorded them | Partial and uneven. Large and well-known companies are covered far better than mid-size ones. No technology stack, revenue or contacts. Can be out of date; every record shows the Wikidata page and its last-modified date |
| Company profile and facts | Wikidata, accepted only if the recorded website matches the account's domain | Same as above |
| News headlines and signals | **GDELT** (headline, publisher, URL, date) | Free best-effort service with a strict rate limit (one request per 5 seconds) and occasional outages; a run reports "gdelt: unavailable" and continues. Headlines are weak evidence, so they are never scored until a person accepts them |
| Hiring signals | **Greenhouse public job boards** (`greenhouse`) | Only companies that publish a Greenhouse board; board token is derived from the company name/domain and accepted only if the board's own name matches the company. Open roles show hiring, not buying intent, so they go to review like every signal. Verified live (Stripe, Airbnb) |
| Company announcements | **Company newsroom feeds** (`newsroom`) | Reads only the RSS/Atom feed the company advertises on its own home page and hosts on its own site; items older than 120 days are dropped. Many large sites advertise no feed, so expect many accounts to yield nothing. Honours `robots.txt` (unreachable robots.txt means no fetch). Verified live against a real feed |
| Your own accounts | CSV import (existing feature) | You must have the right to use the data |
| Contacts | **CSV import** (`Contacts, Import contacts CSV`) or a licensed provider | No free public source of people or email addresses exists, and none is invented. Every row needs a `source`; rows arrive `unverified` unless the file says `provider_reported`; `verified` in a file is ignored |
| Signals you found yourself | CSV import (`Signals, Import signals CSV`) | Every row needs a source URL, date and service; lands in the review queue |
| Language model | Anthropic adapter (`LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`) | Written and unit tested; **not yet run against the live API** |
| Email | Resend adapter and webhook | **Not yet run against the live service.** Sending stays blocked until production mode, `OUTBOUND_ENABLED=true`, a verified sender and approvals |

## Start a real workspace on this machine
```bash
npm run setup:real -- --org "Your Company" --email you@yourcompany.com --name "Your Name"
```
This keeps your demo settings as `.env.demo`, writes `.env.real` and `.env.local` (separate database in `.data/real`,
`DEMO_MODE=false`, public sources enabled), creates the organization and owner, creates the six service lines from the
project plan as **drafts without claims**, and prints a generated password once. Then:
```bash
npm run build
```
```bash
npm run start
```
Open http://localhost:3000. Outbound is paused. `npm run use:demo` / `npm run use:real` switch back and forth (stop the
server first; each mode has its own database).

## First hour in the app
1. **Settings, Organization:** sender name and address, footer with your postal identification, enabled markets (for example IN, AE).
2. **Knowledge Base:** describe each service and add only claims your service owner can substantiate; approve them.
3. **ICP Builder:** create and activate a profile (markets, industries, personas, signals).
4. **Account Discovery:** run a search; review results, source and date; import the ones you want.
5. **Accounts:** run research on an account; review the evidence; accept or reject signals (**Signals**).
6. **Contacts:** import your contacts CSV; check and set verification; have a reviewer record a lawful basis per market.
7. Draft content, build a campaign, submit it; a different person approves. Email remains simulated until you connect a provider.

## Connecting what needs an account
Set these as environment variables (hosted: in the host's secret store; never in Git). Names are in `.env.example`.
- **Language model:** `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, optionally `LLM_MODEL`, `LLM_DAILY_BUDGET_USD`. Model calls then send account facts and headlines to Anthropic: confirm your data-processing terms first.
- **Licensed company/contact data:** `DATA_PROVIDER_URL` (and `DATA_PROVIDER_API_KEY`) pointing to a service that implements `POST /accounts/search`, `/accounts/evidence`, `/contacts/enrich`, `/signals/events` (response shapes: `src/modules/integrations/providers.ts`). Vendor APIs differ, so a small adapter in front of the vendor is needed; this has not been built for any vendor because none is chosen.
- **Email:** `EMAIL_PROVIDER=resend`, `EMAIL_API_KEY`, `RESEND_WEBHOOK_SECRET`, `APP_ENV=production`, `OUTBOUND_ENABLED=true`, a hosted database (`DATABASE_URL`), and SPF, DKIM and DMARC on the sending domain. Point the provider's webhook at `/api/webhooks/email/resend`.
- **Hosting:** see [runbook.md](runbook.md). Use a managed PostgreSQL; the embedded database is for one machine only.

## Before any real message is sent
Legal and privacy sign-off for each market; a reviewed lawful basis for every recipient; verified sending domain; small
approved test campaign to your own addresses first; suppression and unsubscribe tested; named launch approver. The
product enforces these as gates, but it cannot decide for you whether you may contact a person.

## Checking the sources yourself
`npm run test:live` calls the real Wikidata and GDELT services (network required; skips GDELT if unreachable).

## Adding more free sources: `PUBLIC_DATA_SOURCES`
`PUBLIC_DATA_SOURCES=wikidata,gdelt,greenhouse,newsroom` (any subset). All four need no key and supply companies and
signals only, never people or email addresses.

**Considered and not added.** Companies House (UK) and OpenCorporates need an API key in practice, so they are not
"free, no key" sources; add them as licensed providers if you obtain keys. SEC EDGAR filings are keyless but cover US
filers only and are matched by company name, which risks attaching a filing to the wrong company, so it is left out.

**Safety of the newsroom fetcher.** Account domains come from stored data, so the fetcher is a possible request-forgery
vector and is restricted accordingly (`src/lib/safe-fetch.ts`): HTTPS on port 443 only; no IP literals, `localhost`,
`.local` or `.internal` names; the name is resolved once and the request is refused if any address is private, loopback,
link-local or otherwise non-public (the same checked address is used to connect); redirects must stay on the company's
own site; responses are capped at 1.5 MB with a 10 s timeout; one request per second; `robots.txt` is checked first.
The User-Agent is generic (`KANGrowthEngine/0.1`) and carries `PUBLIC_DATA_CONTACT` only if you set it.
