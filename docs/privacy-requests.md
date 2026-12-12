# Data-subject requests (M19)

Settings → Privacy requests (owners and admins, permission `privacy:erase`). API under `/api/v1/privacy/requests`.

**Logging.** A request records its kind (access or erasure), the date received and a due date 30 days later (`DEADLINE_DAYS`; confirm the deadline that applies to you with your privacy adviser). The person's address is stored only as a SHA-256 hash (for matching) and a masked form such as `d***@example.com`. A second open request of the same kind for the same person is refused. Overdue requests are flagged.

**Matching.** Exact business email, case-insensitive, across contacts, website form submissions and chat sessions. The preview shows counts only.

**Access.** One click collects contact records, their sources, lawful-basis records, messages sent, replies, form submissions and chat transcripts into a JSON file for download, completes the request and records counts. The file is not stored by the app; handle it securely and send it through a channel that confirms the recipient.

**Erasure.** In one transaction: contact records are erased (existing contact erasure: name, email, title, department, country and sources removed, queued messages stopped, message bodies and reply text cleared); form submissions have name and email replaced and answers cleared; chat sessions are deleted with their messages; inbox threads for those records have subject and preview cleared; a hashed suppression is added even if nothing was held, so the address cannot be imported and contacted again. A failure rolls everything back.

**Legal hold.** Erasure, through this workflow and the single-contact erase tool alike, is refused while a legal hold is in force. The request stays open and its due date keeps running, which is visible on the page.

**Reject.** A request can be closed with a reason, for example when identity could not be confirmed. Identity verification itself is a human step; record how it was done in the note.

**Audit.** `privacy.request_opened`, `…_access_fulfilled`, `…_erasure_fulfilled`, `…_rejected`, plus the per-contact `privacy.contact_erased`. Audit entries carry counts and ids, not the address or message content.

**Not covered:** copies held by email or data providers and in HubSpot, backups, the audit log's identifiers, other tables that mention a person only inside free text (notes, opportunity text), and matching by name or phone. Nothing here has been reviewed by counsel; it is a tool, not a legal determination.
