# Enrichment waterfall and data quality (M5)

## Waterfall
Contact enrichment tries the organisation's configured providers in order (`Settings → Enrichment`, `POST /api/v1/enrichment/waterfall`, needs `integration:manage`). Providers not yet configured are appended, enabled. A run for one account stops when it has **3 contacts with a business email that is verified or provider-reported**, or the **$1.00 per-run budget** would be exceeded.

- **Failure handling:** a provider error is recorded and the run moves to the next provider. Calls use bounded retry with jitter and a per-provider circuit breaker; an open breaker is recorded as `skipped_breaker`.
- **Validation:** every provider record is checked against a Zod schema. Invalid records and personal-email addresses are counted as rejected and never stored.
- **Merging:** an existing contact (matched by email, else by name within the account) is only filled in where fields are empty, and its verification status only moves up (`unknown` → `unverified` → `provider_reported` → `verified`). `invalid`, `disputed` and `stale` are never overwritten by provider data. Every contribution adds a source row (provider, retrieval time).
- **Verification:** unverified contacts (up to 25) go to the verification provider if one is configured; otherwise they keep the status the source reported.
- **Idempotency:** each provider call is one row in `enrichment_attempts`, unique per (account, run key, provider, stage). Replaying a run does not call completed providers again.
- **Eligibility is unchanged:** enriched contacts still need a reviewed lawful basis, and suppression is checked at send time.
- **Trigger:** `POST /api/v1/accounts/:id/enrich` (needs `agent:run`) starts a durable workflow and returns 202. Account research uses the same waterfall. `GET /api/v1/enrichment/attempts` lists calls.

## Data quality
`/app/data-quality` and `GET /api/v1/data-quality` report counts from stored records: account and contact field completeness, research freshness (90 days), verification staleness (180 days), contact coverage, pending duplicates, provider success/yield/cost/latency (30 days), and the 15 least complete accounts. Overall score = 40% account completeness + 30% contact completeness + 30% coverage; fixed in code (`QUALITY_WEIGHTS`).

## Not included
Company-level (firmographic) waterfall, per-field provenance beyond source rows, scheduled re-verification, and per-org budget settings (budget is a code default).

## Spend limits and re-verification (M9)

Settings, Enrichment. Changing limits needs `integration:manage`, a reason, and is audited.

- **Limits:** per account run (default $1) and per day across all runs (default $20, resets 00:00 UTC). Spend is the sum of recorded attempt costs. Every run is capped by the smaller of its request, the per-run limit and what is left today, and is refused with `BUDGET_EXCEEDED` when nothing is left. A daily limit of 0 switches paid enrichment off.
- **Re-verification:** contact emails whose last check is older than 180 days (or never checked) are re-checked with the verification provider. Invalid results downgrade the contact so it stops counting as usable; verified results refresh the date; inconclusive results change nothing. It never fetches new people.
- **Scheduled** runs happen from the maintenance cron only when "Re-verify stale contacts automatically" is on (off by default), up to 50 contacts per run, oldest first, within the daily limit. "Re-verify now" runs the same logic manually. Spend is recorded as `reverification` attempts, one row per account per day.
- A failing provider stops the run; the next scheduled run continues. Not verified against a live verification provider.

## Firmographic waterfall (M12)

Settings, Enrichment, "Company data". Providers are ordered per organization (stored with capability `firmographics`, separate from the contact order). It runs first inside the durable enrichment step, then contact enrichment follows; a firmographic problem never blocks contacts.

- **Fills only what is empty:** industry, employee band, country, technologies (technologies only when the account has none). Existing values are never overwritten, whoever entered them, and the legal name is never changed.
- **Validation:** records are Zod-validated (country is a two-letter code, employee band looks like `1001-5000` or `5000+`); a malformed record is rejected whole. Records below 0.5 confidence are ignored.
- **Provenance:** each accepted record becomes a source record (provider, retrieval time, confidence, what was filled) and an audit entry listing the field names filled. The account is re-scored after a fill.
- **Controls:** stops when nothing is missing, honours the same per-run and daily limits as contact enrichment (a provider call costs the provider's per-record price), per-provider circuit breaker, replay-safe attempt log (`firmographics` stage).
- **Provider contract** (defined by this repo for a licensed adapter): `POST /accounts/firmographics` with `{ "domain": "x.com" }` returns `null` or `{ ref, industry?, employeeBand?, countryCode?, technologies?, legalName?, confidence }`. Not verified against any real vendor; the demo provider serves fictional data only.
