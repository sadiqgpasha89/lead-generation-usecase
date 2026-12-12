# Context assistant

Account page, "Ask the context assistant" (requires `agent:run`). API: `POST /api/v1/assistant/ask` with `{ accountId, question }`.

**What it does:** answers a question about one account using only recorded evidence, and shows what each statement rests on.

**How it stays grounded**
1. Evidence is gathered by deterministic, permission-checked code (the same services as the web app): profile, latest fit score, recorded facts, *accepted and unexpired* signals, latest intent per topic, and live read-only HubSpot company context if connected. No contact names or emails are retrieved. Pending, rejected and expired signals are excluded.
2. The model (agent `A15-context-assistant`, prompt `context-qa-v1`) receives the question and the evidence, and returns short statements labelled fact, inference or unknown, each citing evidence ids. It has no tools and cannot read anything else.
3. Code then enforces grounding: any fact or inference citing no evidence that was actually supplied is dropped, invalid ids are stripped, and if nothing remains the answer is "the recorded evidence does not answer this question". The UI shows how many statements were removed.

**Records:** each question is an agent run with provider, model, prompt version, tokens and cost, subject to the daily AI budget. The question text is not stored (only its length). Limited to 30 questions per user per hour.

**Limits**
- The account page answers about one account. For several, see below.
- With the offline (mock) provider no model interprets the question; it restates the recorded evidence and says so. A real answer needs `ANTHROPIC_API_KEY`; not verified against a live model here.
- Buying-committee data and contacts are deliberately not included.

## Several accounts (M17)
Audience page, "Ask about this audience" (requires `agent:run`). API: `POST /api/v1/assistant/ask-many` with `{ question, audienceId }` or `{ question, accountIds: [2 to 8 ids] }`.

- Same grounding as above (agent `A16-multi-account-assistant`, prompt `context-qa-multi-v1`). Evidence ids are namespaced per account (`a1:signal:…`) and every evidence line names its company, so a citation cannot be attributed to the wrong account.
- At most 8 accounts. For an audience, the 8 with the highest fit score are used, and the answer reports "N of M accounts" so a cut is never silent.
- To fit the model's 60-item evidence limit, each account contributes at most 7 items, in this order: profile, score, accepted signals, intent, CRM, recorded facts.
- Access is checked per account with the same services as the single-account assistant, so an id from another organization fails the whole request. No contact data is used.
- The offline generator restates evidence and does not compare accounts. Comparison quality depends on a real model and has not been checked here.
