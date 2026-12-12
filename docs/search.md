# Advanced search

`/app/search` (Companies | People), `POST /api/v1/search/companies`, `POST /api/v1/search/people`, `GET /api/v1/search/fields?scope=accounts|contacts`, and the MCP `search_companies` tool.

## Filter language
A filter is JSON: a **group** `{ "op": "and"|"or", "not"?: true, "children": [...] }` or a **condition** `{ "field", "op", "value" }`.
Limits: 4 levels deep, 40 nodes. Unknown fields, operators that do not fit the field, and malformed values are rejected with `VALIDATION_ERROR`. Values are always bound parameters; nothing is interpolated into SQL.

| Scope | Fields |
|---|---|
| Companies | name, domain, country, industry, employeeBand, status, technology, score (0–100), signal (type, withinDays, includePending), intent (topicId, minScore, lookbackDays), inAudience, hasContacts |
| People | title (with synonyms: CIO, CTO, CISO, VP, director …), seniority, department, country, verification, name*, accountName, accountIndustry, accountCountry, accountIntent, suppressed |

\* `name` filtering requires `contact:read_pii`; other roles get a validation error, so a masked name cannot be probed by filtering.

Operators: `eq neq in nin contains ncontains gte lte between has` (per-field subset, see the fields endpoint).
Companies are ordered by fit score with a cursor; people by name with page numbers (max 200). The first page also returns a total. The URL carries the filter (`?f=` base64url JSON), so searches are shareable and can be stored with **Save current view**.

## Not included
Search-result export, relationship-based conditions ("works at accounts where…" beyond the fields above), full-text/fuzzy ranking, and a facet sidebar. Intent filters only match observations recorded from a named source.

## Export and facets (M10)

- **Narrow by:** the Advanced search page shows counts for the current result set (companies: country, industry, employee band, status; people: seniority, department, country, verification). Clicking a value adds an `eq` condition to the current filter. API: `GET /api/v1/search/{companies|people}/facets?f=<filter>`.
- **Export companies:** CSV of up to 5,000 matching accounts, no personal data. Requires `export:create`. API: `GET /api/v1/search/companies/export?f=<filter>`.
- **Export people:** requires **both** `export:create` and `contact:read_pii` and a stated reason. Never includes people without a business email, or anyone suppressed in the workspace or globally (by contact, email or domain). Cells that start with a formula character are neutralised. API: `GET /api/v1/search/people/export?f=<filter>&reason=<text>`.
- Both exports are audited with the row count, whether it was truncated, and a hash of the filter (not its content); the people export also records the reason. Roles that cannot export see no export control. Exports are unaffected by legal hold, which only blocks deletion.
- Limits: 5,000 rows per export, so very large sets must be narrowed; no scheduled or emailed exports.

## Free-text search (M14)
Companies search accepts a free-text box (`text` in the API, `q` on the page) next to the structured filter; both apply together.

- Every word must appear in the company name, domain, industry or a technology, so more words narrow the result. Case and punctuation are ignored (`acme corp`, `Acme-Corp`).
- Results are ordered by a fixed relevance ladder, then by fit score: exact name (5), name starts with the text (4), a word of the name starts with it (3), name or domain contains it (2), industry or technology only (1). The ordering is plain SQL, reproducible, and uses no model.
- Pagination uses the same opaque cursor; it encodes relevance and score together.
- Not included: typo tolerance (misspellings do not match), stemming, and free text on the People search.
