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

## More triggers (M11)

| Trigger | Fires when | Specific condition |
|---|---|---|
| `account_status_changed` | An account's status actually changes (a no-op change does not fire). | `toStatuses`: moved to one of these |
| `contact_coverage_gap` | An enrichment run finished with **no usable contact**, and every enabled provider answered (a provider error, open breaker or exhausted budget is not a finding). At most one event per account per day. | none |

Shared conditions (fit score, country, industry) apply to every trigger. The fixed safety rule still applies: accounts that are customers, competitors, partners, excluded or archived are never acted on, so a rule watching a move *to* `customer` never runs. A coverage-gap workflow cannot include "enrich contacts", because enrichment is what raises the gap. Dry run supports both triggers.

## Actions that need approval (M15)
`change_status` (move an account to prospect, former customer, excluded or archived) never runs on its own. Customer, partner and competitor are not valid targets, because those are relationship facts people set.

- When a run reaches the action it parks as **awaiting approval**, earlier actions in the run having already executed, and an approval request appears on the Approvals page.
- The approval is bound to a hash of this run, action position, account and the account's **current status**. If the account changes before a decision, the request goes stale, the run is cancelled and a new request is made only if the rule fires again.
- Decider needs `workflow:manage`. The person who last activated the workflow cannot approve its actions unless the organization allows self-approval. Rejecting or requesting changes cancels the run. Requests expire after 7 days (swept by the daily maintenance run, and checked at decision time).
- Approving resumes the run. The workflow must still be active, and the account must still not be in a protected state, or the action is skipped/cancelled.
- The change is audited (`workflow.approval_requested`, `workflow.action_approved|rejected`, `workflow.account_status_changed`). It deliberately does not raise `account_status_changed`, so workflows cannot trigger each other.
- Still not offered: any action that sends to people, calls an outside URL or writes to the CRM.

### Send to HubSpot (M16)
`sync_to_crm` uses the same approval gate. After approval it runs the normal HubSpot sync for that one account: it creates the company only if no company matches by domain, otherwise writes only the KAN-owned properties (`kan_fit_score`, `kan_top_signal`); competitor, excluded and archived accounts are never sent, and no people or email addresses are sent. Audit entries (`crm.company_created` / `crm.company_updated`) carry the workflow run id.
- If HubSpot is not connected or errors, the run fails and can be retried from the workflow page (the approval stays valid until it expires).
- Saving or activating a version with this action also requires `crm:sync` (and `change_status` requires `account:write`), so wrapping an action in a workflow cannot add authority. With the built-in roles every role that can manage workflows already holds both.
- Tested only against an in-memory HubSpot stand-in, not a real portal.
