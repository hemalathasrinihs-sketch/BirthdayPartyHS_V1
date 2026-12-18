# Open architecture and product decisions

This register records items left open by the SDD, Database Design, and API Design documents, plus cross-document gaps identified during review. No answer below is assumed by the scaffold.

## Product and API behavior

- Decide whether guests can upload gallery photos before archival. The SDD/database model imply guest uploads, while the API upload routes currently require organizer membership.
- Resolved for Phase 2D: the Owner may soft-delete ACTIVE and ARCHIVED events. Deletion releases event locks transactionally and is recoverable for 30 days. Restoration to ACTIVE requires every organizer to be free of another active-event lock; otherwise return `409 ACTIVE_EVENT_CONFLICT` and leave the event deleted.
- Resolved for Phase 2C: sign-in does not activate a pending co-organizer membership; a verified matching Google email and explicit acceptance are required. Reinvitation reuses the event/email membership record and clears old active identity/timestamps. MVP 1 does not maintain a membershipHistory array or send invitation email.
- Define RSVP matching/upsert behavior for approximate family-name matches, concurrent repeat submissions, and organizer correction/merge/separation.
- Clarify how an unverified guest safely retrieves or updates only their family RSVP through the shared invitation link, while retaining the no-verification requirement.
- Decide whether essential organizer-notice emails are included in V1 and align the notification type model across the documents.
- Specify the receipt upload completion/metadata flow and receipt-file deletion behavior.
- Specify durable retry handling for individual photo deletion when S3 deletion partially fails.
- Choose cursor-based or page-based pagination and make the success response `meta` field convention consistent.
- Define expense settlement semantics separately from expense `PAID`/`PENDING` status and split contribution amounts.
- Define exact RSVP/task reminder timing, timezone rules, frequency, and resend limits.

## Lifecycle, files, and operations

- Resolved for Phase 2D: archive at 00:00 at the start of the seventh calendar day after the event date in the event timezone (for example, January 15 archives at January 22 00:00). Access checks treat `archiveAt <= now` as archived even before the scheduled job runs.
- Decide whether archived events can be reopened or edited.
- Resolved for Phase 2D restoration: before `archiveAt`, restore as ACTIVE and atomically reacquire all organizer locks; at or after `archiveAt`, restore as ARCHIVED without locks. Any conflicting organizer lock causes `409 ACTIVE_EVENT_CONFLICT`; no memberships or locks are partially restored.
- Physical deletion after the 30-day recovery period remains separate scheduled work; Phase 2D enforces the recovery cutoff but does not purge MongoDB records or object storage.
- Resolved for Phase 2E: authenticated organizers see their active and archived events with their role; deleted events and restoration controls are Owner-only. The dashboard reuses the Phase 2D restore API and does not duplicate lifecycle rules. Task, RSVP, budget and return-gift summaries remain future integrations until those modules provide persisted data.
- Set file size limits and allowed formats for organizer photos, guest photos, and receipts.
- Resolved for Phase 2D link management: Owner may rotate links; invitation tokens retain the prior token for 24 hours, while gallery rotation immediately invalidates the previous token. Token verification checks the uncached key-version registry and fails closed. Independent link disablement remains open.
- Decide backup retention and any S3 versioning separately from the 30-day soft-delete window.
- Choose rate-limiting controls for public RSVP, gallery, and upload-intent endpoints.
- Confirm the MongoDB Atlas tier supports the required multi-document transactions.
- Verify the chosen Next.js version and features against the AWS Amplify Hosting configuration before deployment.
- Decide whether audit logs are needed; application logging remains excluded from V1.

## Scaffolded authentication choice

JWT sessions with the custom MongoDB `users` collection are approved. The MongoDB Auth.js adapter and separate sessions collection remain out of scope unless a specific requirement is reviewed and approved.

## Approved decisions for Phase 3A

- Birthday themes are predefined. Stable IDs are `superhero`, `princess`, `jungle_safari`, and `space_adventure`; store IDs in MongoDB and use their labels only for display.
- Event creation permits a past calendar date only while the event's timezone-aware archiveAt (midnight at the start of the seventh day after the event date) is later than now. Reject creation at or after archiveAt.
- **Approved V1 rule:** Event creation idempotency keys are UUID v4 values scoped to the Owner and retained for 24 hours from record creation. Within that period, the same key and request returns the original sanitized event snapshot, and the same key with different event details returns `409 IDEMPOTENCY_KEY_REUSED`. After expiry the key may be reused, even if MongoDB TTL cleanup has not removed the record; request handling enforces logical expiry. Replays never return invitation/gallery URLs because raw tokens are not persisted.

## Phase 3B decisions

- Implement the documented event GET and PATCH handlers and services for organizer details.
- Recalculate archiveAt from the resulting date and timezone on either change. Reject the whole edit at or past the new deadline, preserving event data and locks.
