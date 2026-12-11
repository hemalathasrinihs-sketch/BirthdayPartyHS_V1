# Open architecture and product decisions

This register records items left open by the SDD, Database Design, and API Design documents, plus cross-document gaps identified during review. No answer below is assumed by the scaffold.

## Product and API behavior

- Decide whether guests can upload gallery photos before archival. The SDD/database model imply guest uploads, while the API upload routes currently require organizer membership.
- Define whether an Owner may delete an active event or only an archived event; define the restored status and active-membership lock behavior.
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

- Confirm the exact local-time archive boundary seven days after the event date.
- Decide whether archived events can be reopened or edited.
- Define deleted-event dashboard visibility and restore confirmation.
- Set file size limits and allowed formats for organizer photos, guest photos, and receipts.
- Decide gallery-link rotation/revocation/disablement and whether V1 generates thumbnails.
- Decide backup retention and any S3 versioning separately from the 30-day soft-delete window.
- Choose rate-limiting controls for public RSVP, gallery, and upload-intent endpoints.
- Confirm the MongoDB Atlas tier supports the required multi-document transactions.
- Verify the chosen Next.js version and features against the AWS Amplify Hosting configuration before deployment.
- Decide whether audit logs are needed; application logging remains excluded from V1.

## Scaffolded authentication choice

JWT sessions with the custom MongoDB `users` collection are approved. The MongoDB Auth.js adapter and separate sessions collection remain out of scope unless a specific requirement is reviewed and approved.
