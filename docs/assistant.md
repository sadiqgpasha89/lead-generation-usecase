# Context assistant

Account page, "Ask the context assistant" (requires `agent:run`). API: `POST /api/v1/assistant/ask` with `{ accountId, question }`.

**What it does:** answers a question about one account using only recorded evidence, and shows what each statement rests on.

**How it stays grounded**
1. Evidence is gathered by deterministic, permission-checked code (the same services as the web app): profile, latest fit score, recorded facts, *accepted and unexpired* signals, latest intent per topic, and live read-only HubSpot company context if connected. No contact names or emails are retrieved. Pending, rejected and expired signals are excluded.
2. The model (agent `A15-context-assistant`, prompt `context-qa-v1`) receives the question and the evidence, and returns short statements labelled fact, inference or unknown, each citing evidence ids. It has no tools and cannot read anything else.
3. Code then enforces grounding: any fact or inference citing no evidence that was actually supplied is dropped, invalid ids are stripped, and if nothing remains the answer is "the recorded evidence does not answer this question". The UI shows how many statements were removed.

**Records:** each question is an agent run with provider, model, prompt version, tokens and cost, subject to the daily AI budget. The question text is not stored (only its length). Limited to 30 questions per user per hour.

**Limits**
- One account per question. No cross-account analysis (use Advanced Search and the MCP server for that).
- With the offline (mock) provider no model interprets the question; it restates the recorded evidence and says so. A real answer needs `ANTHROPIC_API_KEY`; not verified against a live model here.
- Buying-committee data and contacts are deliberately not included.
