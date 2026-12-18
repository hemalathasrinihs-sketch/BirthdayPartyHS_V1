# Database Design Document

Source PDF: `Database-Design.pdf`

## Page 1

Birthday Party Management — Database Design V1.0 Page 1
Birthday Party Management Application
Database Design Document — V1.0 | 30 November 2026
1. Purpose and technology
This document describes the V1 database design for a children's birthday party management application. The application uses
MongoDB Atlas, a Node.js modular-monolith backend, Auth.js with Google Sign-In, and Amazon S3 for photo and receipt files.
The design aims to remain lightweight while enforcing the agreed product rules.
Important: Store money as integer paise. Store S3 object keys—not public URLs—in MongoDB. Enforce authorization in the
backend. Use MongoDB transactions for multi-document rules that must remain consistent.
2. Confirmed V1 rules
 One active event per organizer user, whether Owner or Co-organizer.
 Owner has full control. Co-organizers cannot change Owner settings or delete the event.
 Organizer login is Google Sign-In through Auth.js. Guests do not need accounts, passwords or OTP.
 One shared invitation link per event; anyone with it can RSVP. One RSVP record per family; repeat submissions update it.
 Guest-uploaded photos appear immediately. Photos and receipts are stored in a private S3 bucket.
 Photos remain after archive until deleted. Owner can permanently delete individual gallery photos; Co-organizers cannot.
 Events archive seven days after the event date. Owner-deleted events are recoverable for 30 days before permanent purge.
 Expense splits total 100%. Return-gift costs must not be double-counted.
 Tasks have To Do, In Progress and Completed statuses; organizers claim tasks themselves.
 V1 excludes application logs, application-log collections and application-log alarms.
3. Collection overview
Collection Purpose
users Organizer identity and profile linked to Google identity.
events Birthday event details, lifecycle and hashed access tokens.
eventMembers Owner/co-organizer membership, including pending and removed states.
activeEventMemberships Enforces one active event per organizer.
eventCreationIdempotency Prevents duplicate event creation requests.
guestGroups Family-level RSVP records.
tasks Checklist, task claims and comments.
expenses Expense, payer and receipt reference.
expenseSplits Percentage responsibility and paid contribution per organizer.
returnGifts Return-gift quantities, costs and distribution.
scheduleItems Event-day timeline.
photos Gallery and receipt metadata; files are in S3.
notifications Notification delivery state and retry/idempotency data.


## Page 2

Birthday Party Management — Database Design V1.0 Page 2
4. Collection definitions
4.1 users
Organizer account records.
Field Description
_id MongoDB ID
googleSubject Stable Google identity subject; unique
email Verified Google email
displayName Display name
profileImage Optional profile image URL
createdAt / updatedAt Timestamps
Notes: With custom JWT sessions, use this application collection. If the Auth.js MongoDB adapter is chosen, follow its expected
user/account schema.
4.2 events
Birthday event and lifecycle record.
Field Description
_id MongoDB ID
ownerId Reference to users._id
childName String
eventDate Date-only string in YYYY-MM-DD form, interpreted with timezone
timezone IANA timezone, e.g. Asia/Kolkata
theme Stable predefined theme ID: `superhero`, `princess`, `jungle_safari`, or `space_adventure`; store the ID, not its display label
venue Embedded venueName, address, contactPerson, contactPhone, directionsUrl
status ACTIVE | ARCHIVED | DELETED
invitationTokens Array of invitation token metadata: hash, keyVersion, tokenVersion, status (CURRENT | PREVIOUS), and validUntil for PREVIOUS tokens
galleryTokens Array of separate gallery token metadata: hash, keyVersion and tokenVersion; retain only currently valid metadata so rotation immediately invalidates prior links
archiveAt Scheduled archive timestamp, calculated from eventDate and timezone by the event lifecycle service
Date and timezone edits require a resulting archiveAt strictly later than now. The edit transaction writes the active membership and event together to detect concurrent removal or lifecycle changes. It leaves active-event locks unchanged.
archivedAt Nullable timestamp
deletedAt / purgeAt Deletion time and 30-day purge deadline
createdAt / updatedAt Timestamps
Notes: Store hashes, not raw access tokens or key material. Every persisted event has exactly one CURRENT invitation token and at most one PREVIOUS invitation token. A PREVIOUS invitation token expires 24 hours after rotation and is rejected at or after validUntil even if its metadata remains stored. Rotation sets validUntil to exactly 24 hours after rotation. Key-version revocation invalidates all associated tokens immediately. Gallery token metadata is separate from invitation metadata; gallery rotation immediately invalidates the previous token. The repository derives archiveAt from eventDate and timezone for new events and recalculates it when an active event's date or timezone changes.
4.3 eventMembers
Event membership and pending co-organizer memberships.
Field Description
_id MongoDB ID
eventId Reference to events._id
userId Reference to users._id; nullable while pending
email Normalized verified Google email
role OWNER | CO_ORGANIZER
status ACTIVE | PENDING | REMOVED
invitedAt / joinedAt / removedAt Relevant invitation and membership timestamps
createdAt / updatedAt Timestamps
Notes: Use unique indexes for linked (eventId, userId) memberships and normalized (eventId, email) memberships where email is a string. Create the Owner membership with the event. Preserve removed records. Pending records have a null userId and normalized verified email. Sign-in alone does not activate a pending membership; explicit acceptance links the internal user ID. Reinvitation reuses the same event/email record, clears userId, joinedAt and removedAt, and updates invitedAt. MVP 1 does not keep a membershipHistory array. Phase 2C does not send invitation email.
4.4 activeEventMemberships
Atomic lock enforcing one active event per user.
Field Description
_id MongoDB ID
userId Reference to users._id; unique


## Page 3

Birthday Party Management — Database Design V1.0 Page 3
Field Description
eventId Reference to events._id
role OWNER | CO_ORGANIZER
createdAt / updatedAt Timestamps
Notes: Create/release this record in the same transaction as membership activation, archive or deletion. Restore locks only
when state-based restoration selects ACTIVE; check all organizers before inserting any lock and rely on the unique userId
index to protect concurrent restores.
4.5 guestGroups
One RSVP record per family.
Field Description
_id MongoDB ID
eventId Reference to events._id
familyName String
normalizedFamilyName Normalized lookup value
contactName String
response ATTENDING | NOT_ATTENDING
attendeeCount Integer
createdAt / updatedAt Timestamps
Notes: Do not make normalizedFamilyName unique; different families can share a surname. Matching is approximate. Public
endpoints must not expose the full guest list.
4.6 tasks
Organizer checklist items.
Field Description
_id MongoDB ID
eventId Reference to events._id
title / description String fields
dueAt Nullable timestamp
assignedTo Optional organizer user reference
claimedBy Organizer user reference
status TODO | IN_PROGRESS | COMPLETED
comments Embedded array: author, text, createdAt
createdAt / updatedAt Timestamps
Notes: Claim with an atomic conditional update so two organizers cannot claim the same unclaimed task.
4.7 expenses
Expense and payer record.
Field Description
_id MongoDB ID
eventId Reference to events._id
title String
category Decoration, food, cake, photography, venue, return gifts, games/entertainment, miscellaneous
amountPaise Integer INR paise
payerUserId Organizer who paid
paymentStatus PAID | PENDING
receiptPhotoId Optional reference to photos._id
createdAt Timestamp
Notes: Keep expense payment status distinct from settlement of each organizer's split.
4.8 expenseSplits


## Page 4

Birthday Party Management — Database Design V1.0 Page 4
Each organizer's responsibility for an expense.
Field Description
_id MongoDB ID
eventId / expenseId References to events and expenses
userId Organizer user reference
percentageBasisPoints Integer; 10000 = 100%
shareAmountPaise Calculated share in paise
paidAmountPaise Contribution toward this split
createdAt Timestamp
Notes: Percentages total 10000 basis points. Allocate rounding remainder deterministically. Unique index: (expenseId, userId).
4.9 returnGifts
Return-gift stock and distribution.
Field Description
_id MongoDB ID
eventId Reference to events._id
itemName String
quantity Integer
unitCostPaise Integer
purchasedQuantity Integer
distributedQuantity Integer
createdAt Timestamp
Notes: Do not double-count return-gift spending in event budget totals.
4.10 scheduleItems
Editable event-day timeline.
Field Description
_id MongoDB ID
eventId Reference to events._id
title String
startAt / endAt Timestamps interpreted in event timezone
sortOrder Integer
createdAt Timestamp
4.11 photos
Metadata for gallery photos and receipt files; binary objects live in private S3.
Field Description
_id MongoDB ID
eventId Reference to events._id
s3Key Private S3 original object key
thumbnailS3Key Optional thumbnail key
fileType / contentType Classification and MIME type
sizeBytes Integer
uploaderUserId Optional organizer user reference
uploaderType ORGANIZER | GUEST
purpose GALLERY | RECEIPT
createdAt Timestamp
Notes: Owner can permanently delete individual GALLERY photos; Co-organizers cannot. Delete original and thumbnail in S3,
then remove MongoDB metadata. If S3 deletion fails, retain the record and retry. Owner deletion remains allowed after archive.
Receipt files remain organizer-private.


## Page 5

Birthday Party Management — Database Design V1.0 Page 5
4.12 notifications
Notification delivery state (not application logs).
Field Description
_id MongoDB ID
eventId Reference to events._id
recipient User/email identifier
type INVITATION | RSVP_REMINDER | TASK_REMINDER
scheduledAt Timestamp
status PENDING | PROCESSING | SENT | FAILED
attemptCount Integer
sentAt Nullable timestamp
idempotencyKey Unique deduplication key
Notes: Use for retry-safe delivery. No application logging collection is included in V1.

4.13 eventCreationIdempotency
Idempotency records for event creation requests.
Field Description
_id MongoDB ID
ownerId Reference to users._id
keyHash SHA-256 hash of the raw idempotency key
requestHash SHA-256 hash of the canonical request representation
eventId Reference to events._id
responseSnapshot Sanitized event response snapshot without invitation/gallery URLs or token/security metadata
createdAt Timestamp
expiresAt Expiration timestamp
Notes: Never store the raw idempotency key. Set expiresAt to createdAt plus the approved 24-hour V1 retention period. TTL cleanup is asynchronous; request handling must enforce logical expiry using expiresAt <= now and safely replace an expired record even while it remains physically present. Within the retention window, same-key/same-request calls replay the sanitized response snapshot and same-key/different-request calls conflict. The response snapshot excludes raw invitation/gallery URLs and token/security metadata; an idempotent replay never returns one-time raw links.


## Page 6

Birthday Party Management — Database Design V1.0 Page 6
5. Relationships
 users → events: a user may own multiple events over time.
 events → eventMembers: one Owner and zero or more Co-organizers.
 users → eventMembers: linked membership records; only one activeEventMemberships record per user.
 events → guestGroups, tasks, expenses, returnGifts, scheduleItems, photos and notifications: one-to-many.
 expenses → expenseSplits: one expense has multiple organizer split records.
 expenseSplits → users: each split belongs to one organizer.
6. Recommended indexes
Collection Index
users Unique { googleSubject: 1 }
activeEventMemberships Unique { userId: 1 }; non-unique { eventId: 1 } for transactional archive/deletion lock release.
eventMembers Unique linked membership { eventId: 1, userId: 1 }; unique normalized membership email { eventId: 1, email: 1 } (partial on string email); lookup { email: 1, status: 1 }
events Unique invitation token hashes { invitationTokens.hash: 1 } (partial string values; prevents reuse across events; repository enforces per-event token counts); unique gallery token hashes { galleryTokens.hash: 1 } (partial string values)
eventCreationIdempotency Unique { ownerId: 1, keyHash: 1 }; TTL { expiresAt: 1 }, expireAfterSeconds: 0
guestGroups { eventId: 1, normalizedFamilyName: 1 } (non-unique)
tasks { eventId: 1, status: 1, dueAt: 1 }
expenses { eventId: 1, createdAt: -1 }
expenseSplits Unique { expenseId: 1, userId: 1 }
photos { eventId: 1, purpose: 1, createdAt: -1 }
notifications Unique { idempotencyKey: 1 }; { status: 1, scheduledAt: 1 }

Legacy index note: Previously provisioned databases may retain the old unique `uq_events_gallery_token_hash` index on `galleryTokenHash`. The Phase 2B provisioner does not drop it. Removing it requires a separately approved index migration.
7. Event lifecycle and retention
 ACTIVE → ARCHIVED: archive seven days after the event date, using the event timezone and a consistent local-time rule.
Release active membership locks; retain event and photos. The archive boundary is 00:00 at the start of the seventh calendar day after the event date in the event timezone (January 15 → January 22 00:00). Treat `archiveAt <= now` as archived during access checks even if the scheduled job has not run.
 ACTIVE or ARCHIVED → DELETED: Owner requests soft deletion. Set status DELETED and purgeAt to 30 days later. Keep data during
recovery period.
 DELETED → permanent purge: after 30 days, delete MongoDB event-related records and corresponding S3 objects.
Restore before `archiveAt` to ACTIVE and atomically reacquire locks for all active organizers. If any organizer has a lock for another active event, return `409 ACTIVE_EVENT_CONFLICT` and roll back the restore. At or after `archiveAt`, restore to ARCHIVED without locks. The 30-day recovery window expires at `purgeAt`.
 Individual photo deletion: Owner may delete a gallery photo even after archive. Remove S3 original and thumbnail, then
MongoDB metadata.
8. Security and access rules
 Every protected organizer API must verify active event membership and role on the backend.
 Only Owner can change Owner settings, delete the event, or permanently delete individual gallery photos.
 Guests use unguessable invitation/gallery links. Store token hashes, support rotation and revocation.
 Public RSVP endpoints must not expose guest lists, organizer details, expenses or private settings.
 Use private S3 storage and short-lived presigned URLs after backend authorization. Do not store public S3 URLs as the source
of truth.
 Validate upload MIME type and size. Final upload limits and allowed file types remain to be decided.
 Guest uploads appear immediately; no approval queue is included.
9. Transaction and consistency requirements
 Create event, Owner membership and active membership lock atomically.
 Activate Co-organizer membership and lock atomically; reject if the user already has an active event.
 Archive event and release active membership locks atomically.
 Create expense and all expenseSplits atomically.
 Use atomic conditional updates for task claims.


## Page 7

Birthday Party Management — Database Design V1.0 Page 7
 Notification jobs must be idempotent and safe to retry.
 MongoDB transactions require a replica-set-capable deployment.
10. Background jobs
Use EventBridge Scheduler to trigger AWS Lambda jobs for RSVP reminders, task deadline reminders, event archiving and
30-day deletion purges. Jobs must be idempotent and retry-safe. Email provider remains unselected; Amazon SES is not
assumed.
11. Open implementation decisions
 Choose Auth.js persistence: JWT sessions with custom users collection, or MongoDB adapter using its expected schema.
 Select an email provider; none is selected for V1.
 Set upload size limits and allowed MIME types for guest photos, organizer photos and receipts.
 Define receipt-file deletion behavior and the exact expense settlement workflow.
 Archive boundary resolved: 00:00 at the start of the seventh calendar day after the event date, in the configured timezone.
12. V1 exclusions
No application logs or application-log collection; no CloudWatch application-log alarms; no email/password organizer login; no
guest accounts or OTP; no automated WhatsApp Business messaging; no vendor payment integration; no microservices,
Kubernetes, Kafka or Redis; no photo approval workflow; no separate cake-planning module; and no dietary/allergy module.
