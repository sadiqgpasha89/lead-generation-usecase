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
