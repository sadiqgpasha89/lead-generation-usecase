# Workflow automation (M6)

Rules that react to events and perform **internal** actions. Page: `/app/workflows`. API: `/api/v1/workflows*`. Managing workflows needs `workflow:manage` (owner, admin, marketing manager); everyone with `data:read` can view workflows, runs and tasks.

## Model
- **Trigger:** `signal_accepted` (a reviewer accepts a signal) or `intent_trend` (a recorded intent observation makes the topic `new` or `rising` for an account). Back-filled older observations never fire.
- **Conditions** (all must pass): fit score, country, industry; for signals, type and confidence; for intent, topic, score and trend. A fixed rule cannot be removed: accounts that are customers, competitors, partners, excluded or archived are never acted on.
- **Actions** (1–5, executed in order): create a task (to the account owner, a named member or unassigned), add the account to a **static** audience, assign an owner **only if the account has none**, start the contact enrichment waterfall.
- **Not included, on purpose:** sending email or messages, outside webhooks, CRM writes, Slack/Teams. Each needs its own approval design.

## Lifecycle
- A workflow starts as a **draft**. Activating it (`workflow:manage`, with a confirmation) is the human approval gate; references to audiences and members are re-checked at activation.
- Edits save a **new version**; the live version does not change until a version is activated. **Rollback** is activating an earlier version. **Pause** stops new runs, and queued runs are cancelled rather than executed.
- **Dry run** evaluates a version against a real account and a hypothetical event and returns each check; it writes nothing.

## Execution
- A matching event queues a run **inside the originating transaction**, so a rule can never fire for a change that was rolled back. Actions run after commit and never undo the review or import that triggered them.
- Unique key (workflow, event) makes replays safe; every action is idempotent (tasks are unique per run and action; audience adds and owner assignment are no-ops the second time; enrichment uses a stable key).
- A failed run is retried up to 3 attempts, then becomes **dead** (visible, with its error code) until an operator retries it. Each workflow has a **per-hour run limit** (default 20); excess events are recorded as `rate_limited`.
- Runs are processed right after the triggering request. `POST /api/v1/workflows/process` (or the "Process queue" button) drains anything left over; a scheduler is not configured yet, so call it from a cron if you need guaranteed pickup after a crash.
- Every create, version, activate, rollback, pause, retry and finished run is written to the audit log.

## Limits
Two triggers only (no score-threshold, data-quality or CRM triggers yet), no branching, no approvals step inside a workflow, and no edit-in-place visual canvas.
