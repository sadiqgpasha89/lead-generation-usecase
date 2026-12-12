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
