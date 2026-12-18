# Software Design Document (SDD)

Source PDF: `SDD.pdf`

## Page 1

SOFTWARE DESIGN DOCUMENT
Children's Birthday Party
Management Application
Version 1.0 | 26 November 2026
Purpose
Define a lightweight, implementable Version 1 design based on the product and architecture decisions
made so far.
Status: Initial V1 design baseline. Unresolved decisions are marked as open items.


## Page 2

Children's Birthday Party Management - SDD V1.0 Page 2
Document control
Field Value
Document Software Design Document (SDD)
Product Children's Birthday Party Management Application
Version / date 1.0 / 26 November 2026
Status V1 design baseline
Architecture style Lightweight modular monolith
Audience Product owner, developers and technical reviewers
Document conventions
This document separates confirmed decisions from implementation recommendations. Items marked To be decided are
not finalized. The document is a design baseline, not a claim that the system has already been implemented.
Contents
 1. Introduction and scope
 2. Roles and permissions
 3. V1 architecture
 4. Application modules
 5. Authentication and authorization
 6. Database design
 7. REST API design
 8. Photo and receipt storage
 9. Event lifecycle and deletion
 10. Email and scheduled processing
 11. Security and privacy
 12. Deployment and operations
 13. Non-functional requirements
 14. V1 exclusions
 15. Open decisions


## Page 3

Children's Birthday Party Management - SDD V1.0 Page 3
1. Introduction and scope
The product helps families, friends and professional organizers plan and manage children's birthday parties. V1 contains an
organizer dashboard and a guest-facing portal. The architecture prioritizes a small operational footprint and avoids
unnecessary infrastructure.
1.1 V1 objectives
 Create and manage a children's birthday event with one of four stable theme IDs: `superhero`, `princess`, `jungle_safari`, or `space_adventure`.
 Support Event Owner and Co-organizer roles.
 Provide shared invitations, family-level RSVPs and a photo gallery.
 Manage tasks, expenses, percentage-based expense splits, return gifts and an event-day schedule.
 Store photos and receipts in private object storage.
 Send essential invitation and reminder emails; provider selection remains open.
 Automatically archive events seven days after the event date.
1.2 Scope boundaries
V1 is an MVP. This SDD does not define final screen mockups, exact production capacity, final email provider configuration,
detailed UI copy or a final backup retention schedule.
1.3 Terminology
Term Meaning
Event Owner Creator and owner of an event; has full event control.
Co-organizer Can manage event features except owner settings and event deletion.
Guest / family group Family responding through the invitation link; no guest account.
Active event Event that has not been archived.
Archived event Completed event retained for organizer reference and gallery access.
Deleted event Event in the 30-day recoverable deletion period.
Gallery link Separate shared link for viewing and downloading event photos.
2. Roles and permissions
Role Capabilities Restrictions
Event Owner Manage event, organizers, guests, tasks, expenses, gifts,
schedule, photos and owner settings; delete event.
One active event total per user.
Co-organizer Manage event features and content; view organizer dashboard. Cannot change owner settings or delete event.
Guest Open invitation, submit/update family RSVP before event begins,
view/download gallery photos.
No login; no dashboard, full guest list, expenses,
tasks or settings.
2.1 One active event per user
A user may participate in only one active event at a time, whether as Owner or Co-organizer. The restriction applies across
roles. When the event is archived, active membership is released and the user may participate in another active event.
When a co-organizer accepts an invitation, reject activation with a clear message if that person is already participating in
another active event. Keep the invitation pending. Do not automatically archive the existing event or remove the user's
existing membership.


## Page 4

Children's Birthday Party Management - SDD V1.0 Page 4
2.2 Co-organizer provisioning
The owner enters the co-organizer's Google account email. Normalize it and create a pending membership without looking up
or linking a user account. Google sign-in alone does not activate the membership. A signed-in user with a verified Google
email matching the pending invitation must explicitly accept it. On acceptance, link the internal user ID and acquire the
active-event lock in one transaction. If the user already belongs to another active event, leave the invitation pending.
Reinvitation after removal reuses the same event/email membership and clears its old user ID and membership timestamps.
Phase 2C does not send invitation email; delivery is outside this phase.


## Page 5

Children's Birthday Party Management - SDD V1.0 Page 5
3. V1 technology architecture
Use a modular monolith: one Next.js application contains the user interface, REST route handlers and feature-level
business logic. Scheduled processing is invoked separately but can reuse the same codebase.
Users
Organizer and guest
portals
AWS Amplify Hosting
One Next.js app: UI + REST
API
Application modules
Auth.js, services and
validation
MongoDB Atlas
App records
Amazon S3
Private files
EventBridge + Lambda
Scheduled reminders, archive
and purge
Layer Technology Responsibility
Hosting AWS Amplify Hosting Host the Next.js application.
Frontend Next.js Organizer dashboard and guest portal.
Backend/API Node.js + Next.js Route Handlers REST endpoints and request handling.
Authentication Auth.js + Google OAuth Organizer sign-in and session management.
Database MongoDB Atlas Application records and relationships.
Object storage Private Amazon S3 Birthday photos and expense receipts.
Scheduled jobs EventBridge Scheduler + AWS Lambda Trigger reminders, archiving and purge jobs.
Email Provider not selected Deliver essential invitation and reminder emails.
3.1 Why this is lightweight
The UI and backend share one codebase and deployment. There is no separately operated Express server, Kubernetes
cluster, microservice fleet, Kafka, RabbitMQ or Redis cache. MongoDB Atlas and S3 are managed services. Lambda is
used only for scheduled work.

3.2 Hosting note
AWS Amplify Hosting is the current V1 hosting choice. Confirm the selected Next.js version and required features are
supported by the chosen Amplify configuration before implementation. If not, revisit hosting explicitly rather than silently
adding infrastructure.
4. Application modules
Route handlers should remain thin: authenticate the request, validate input, invoke a service and format the response.
Services enforce business rules and call repositories or storage helpers.


## Page 6

Children's Birthday Party Management - SDD V1.0 Page 6
Module Responsibilities
Auth / users Auth.js configuration, Google identity mapping and user profile.
Events Event details, theme, venue, date, status and lifecycle.
Memberships Owner/co-organizer roles, pending membership and active-event rule.
Guests / RSVP Shared invitation access, family RSVP and organizer guest list.
Tasks Checklist, task claiming, assignment, status and comments.
Expenses Expense records, payer, percentage splits, status and receipts.
Return gifts Items, quantities, unit costs, purchase and distribution tracking.
Schedule Event-day activities, times and ordering.
Photos Presigned uploads, metadata, gallery access and deletion.
Notifications Notification records, templates and email-provider adapter.
Worker Scheduled reminders, archiving and deleted-event purge.
4.1 Suggested source structure
src/
  app/ (organizer pages, guest pages, api routes, auth routes)
  modules/ (auth, users, events, memberships, guests, rsvps, tasks,
    expenses, return-gifts, schedule, photos, notifications)
  lib/ (mongodb, s3, validation, permissions)
  worker/ (scheduled-jobs)

4.2 Organizer dashboard
The authenticated organizer dashboard is a server-rendered view of the signed-in user's event memberships. An authenticated organizer can open the Create Event form to provide a child name, event date, IANA timezone, one predefined theme ID, and basic optional venue details. The create endpoint derives the Owner from the session through the Users Service and transactionally creates the event, Owner membership, active-event lock and 24-hour idempotency record. The Owner-scoped UUID v4 key replays the sanitized result for the same request, conflicts if reused for different details before expiry, and can be reused after logical expiry even while asynchronous TTL cleanup is pending. Replay results never include one-time invitation or gallery URLs. It rejects dates whose timezone-aware archiveAt is at or before now. Successful creation redirects to the dashboard. Resolve the
Auth.js Google subject through the Users Service and use the internal MongoDB user ID for membership queries. Show active
and archived events separately with event-owned timezone/date information and the organizer's role. Navigation links to
the event, archived and Owner-only recently-deleted sections. Event cards show the date/countdown, timezone, theme, venue
when present, status, role and available active organizer details. Archived cards are read-only. Deleted event cards show
the recovery time and an Owner-only restore action; expired restores are disabled. The dashboard calls the existing
Owner-only restore API; lifecycle and active-event conflict rules remain in the Events Service. Dashboard summaries for
tasks, RSVPs, budgets and return gifts are deferred until those modules provide real data. The dashboard creates no new
collections.


## Page 7

Children's Birthday Party Management - SDD V1.0 Page 7
5. Authentication and authorization
5.1 Organizer authentication
Use Auth.js with Google OAuth as the only organizer sign-in method. Email/password login and registration are not
included. Guests do not need accounts, passwords or OTP.
 Organizer selects Sign in with Google.
 Google authenticates the person and returns the OAuth identity to Auth.js.
 Auth.js establishes the application session.
 The application creates or updates the user's profile in MongoDB Atlas.
 Protected API requests validate the session and load the user's event membership and role.
5.2 Identity and roles
Google authenticates identity; MongoDB stores the application's user profile and event-specific role. Use the stable Google
provider subject/account identifier as the external identity key. Match pending co-organizer memberships only against a
verified Google email, not a display name.
5.3 Backend authorization
Every protected API must verify the authenticated user is a member of the target event and that their role permits the
operation. Hiding controls in the UI is not authorization.
Operation Owner Co-organizer Guest
Edit event content Yes Yes No
Manage tasks, expenses, gifts and schedule Yes Yes No
Manage guest list and RSVP records Yes Yes No
Change owner settings Yes No No
Delete event Yes No No
Submit/update RSVP through invitation link N/A N/A Yes, until event begins
View/download gallery through gallery link N/A N/A Yes
5.4 Session design
Use secure, HTTP-only cookies and production HTTPS settings. Keep OAuth client secrets and Auth.js secrets server-side.
Session strategy (JWT or database-backed) remains an implementation decision. A JWT session is a reasonable
lightweight starting point, with current membership/role checked server-side for protected operations. Do not expose secrets
or sensitive authorization data to browser code.
6. Database design
MongoDB Atlas is the system of record. Store file bytes in S3; store metadata and S3 object keys in MongoDB. Use
separate collections for main entities rather than one oversized event document.
Collection Illustrative fields Notes
users googleSubject, email, displayName, profileImage Unique Google subject; verified email.
events ownerId, childName, eventDate, timezone, theme, venue, status,
invitationTokens, galleryTokens, archivedAt, deletedAt, purgeAt
Lifecycle and link token hashes.
eventCreationIdempotency ownerId, keyHash, requestHash, eventId, responseSnapshot, createdAt, expiresAt Event creation replay protection; TTL cleanup is asynchronous and logical expiry is checked by services.
eventMembers eventId, userId/email, role, status Owner and co-organizer memberships.
activeEventMemberships userId, eventId, role Unique userId index enforces one active
event.


## Page 8

Children's Birthday Party Management - SDD V1.0 Page 8
Collection Illustrative fields Notes
guestGroups eventId, familyName, contactName, response, attendeeCount One RSVP per family.
tasks eventId, title, description, dueAt, assignedTo, claimedBy, status,
comments
Task workflow.
expenses eventId, title, category, amount, payerUserId, paymentStatus,
receiptPhotoId
Payer and split are separate.
expenseSplits expenseId, eventId, userId, percentage, shareAmount, paidAmount Percentage-based responsibility.
returnGifts eventId, itemName, quantity, unitCost, purchasedQuantity,
distributedQuantity
Track purchase and distribution.
scheduleItems eventId, title, startAt, endAt, sortOrder Event timeline.
photos eventId, s3Key, thumbnailS3Key, uploaderType, contentType,
sizeBytes, createdAt
Metadata only.
notifications eventId, recipient, type, scheduledAt, status, attemptCount, sentAt Delivery state and retry tracking.
6.1 Important indexes and constraints
 Unique index on users.googleSubject.
 Unique index on activeEventMemberships.userId.
 Unique indexes on invitation/gallery token hashes where present.
 Indexes on eventMembers by eventId + userId and eventId + normalizedEmail.
 Indexes on tasks by eventId + status/dueAt; expenses and photos by eventId.
 Unique idempotency key for each logical notification/reminder.
6.2 Expense calculations
Expense split percentages must total exactly 100%. Calculate each participant's share from amount and percentage, then
compare with amounts paid to calculate outstanding or overpaid amounts. Use integer paise or a decimal-safe
representation for INR; do not use binary floating-point for money.
Example: a cake costs INR 6,000. A pays INR 6,000; shares are A 50% (INR 3,000), B 30% (INR 1,800), C 20% (INR
1,200). A has paid INR 3,000 above their share; B and C have outstanding shares of INR 1,800 and INR 1,200. This records
responsibility; it does not transfer money.
6.3 Transactions
Use MongoDB transactions for critical multi-document operations such as creating an expense and its splits, activating a
membership while reserving the active-event slot, and archiving an event while releasing membership locks. Confirm
transaction support in the selected Atlas deployment tier.


## Page 9

Children's Birthday Party Management - SDD V1.0 Page 9
7. REST API design
Implement REST endpoints as Next.js Route Handlers. Route handlers authenticate, validate and call services; services
enforce permissions, lifecycle rules and consistency.
Area Example endpoint Access
Events GET/POST /api/events; PATCH /api/events/{id} Organizer
Members POST /api/events/{id}/members Owner; membership rules apply
Guests / RSVP GET /api/events/{id}/guests; POST /api/public/invitations/{token}/rsvps Organizer / public token
Tasks GET/POST /api/events/{id}/tasks; PATCH /api/tasks/{id} Organizer
Expenses GET/POST /api/events/{id}/expenses; PATCH /api/expenses/{id} Organizer
Return gifts GET/POST /api/events/{id}/return-gifts Organizer
Schedule GET/POST /api/events/{id}/schedule Organizer
Photos POST /api/events/{id}/photos/upload-url; POST /api/events/{id}/photos/complete Authorized uploader
Gallery GET /api/public/gallery/{token}/photos Gallery token
Lifecycle Owner delete request; scheduled archive/purge processing Owner / worker
7.1 API conventions
 Use JSON bodies and consistent error responses.
 Validate all input on the server; reject invalid fields.
 Paginate potentially large guest, expense, task and photo lists.
 Never trust eventId, role, payerId or uploader identity supplied by the browser without verification.
 Rate-limit public RSVP and upload URL endpoints.
 Public endpoints must not expose the complete guest list or organizer-only data.
 Use idempotency keys for operations that can be retried.
7.2 RSVP duplicate behavior
Maintain one RSVP record per family. A subsequent submission that matches an existing family updates that record.
Family-name matching is approximate and is not identity verification. Similar names or malicious updates are possible
because guests are unverified. Organizers need a way to correct mistaken duplicates, merges or separations.
Guests may update their RSVP through the invitation link until the event begins. Public RSVP responses should reveal only
the minimum information required for that family.
8. Photo and receipt storage
Amazon S3 stores actual files in a private bucket. MongoDB stores file metadata and object keys. The S3 bucket must not
be public, and browser clients must never receive AWS credentials.
8.1 Upload flow
 Uploader requests an upload URL from the backend.
 Backend validates event state, permission, file type, file size and rate limits.
 Backend generates a server-side object key and short-lived presigned S3 URL.
 Browser uploads directly to S3.
 Client calls upload-complete; backend verifies the object and saves metadata in MongoDB.
 Photo appears in the gallery immediately after metadata is saved; no approval step.


## Page 10

Children's Birthday Party Management - SDD V1.0 Page 10
8.2 Key convention
Example S3 keys:
birthday-photos/{eventId}/original/{photoId}.jpg
birthday-photos/{eventId}/thumbnails/{photoId}.webp
receipts/{eventId}/{receiptId}.pdf
8.3 Gallery and receipt access
Use a separate long, random gallery token; store a hash where practical. The application validates the token and event
state, then issues short-lived viewing/download URLs. Invitation and gallery tokens are separate. Receipts are
organizer-only and must never be exposed through public gallery endpoints.
8.4 Upload controls
 Gallery uploads support images; receipt uploads may support images and PDF.
 Set file-size limits and allowed MIME types; verify actual file content.
 Use random object names and avoid personal names in S3 keys.
 Provide photo removal/reporting and allow the organizer to disable uploads.
 Thumbnail generation can be kept simple or deferred if it adds disproportionate complexity.
 After archive, guests cannot upload new photos; existing gallery viewing/download remains available.


## Page 11

Children's Birthday Party Management - SDD V1.0 Page 11
9. Event lifecycle and deletion
9.1 Automatic archiving
Automatically archive an event at 00:00 at the start of the seventh calendar day after its event date, using the
event's configured timezone. For example, an event dated January 15 archives at January 22 00:00 local time. Resolve
local midnight across daylight-saving transitions; when midnight is skipped, use the first valid instant at or after it.
Access and authorization checks treat `archiveAt <= now` as archived even if the scheduled job has not run.
 Set status to ARCHIVED and record archivedAt.
 Release active-event membership locks for owner and co-organizers.
 Disable guest RSVP updates and new guest photo uploads.
 Keep organizer read access to event information.
 Keep gallery viewing and downloads available through the existing gallery link.
 Retain event records, photos and receipts until owner deletion.
9.2 Owner deletion and 30-day recovery
Only the Event Owner can request deletion of an ACTIVE or ARCHIVED event. The event enters a soft-deleted state, is
hidden from normal dashboards, and guest RSVP/upload actions are disabled. Deletion releases active-event locks and
updates lifecycle fields in one transaction. The owner can restore it during the 30-day recovery period. Co-organizers
cannot delete or restore it.
Restore to ACTIVE when `now < archiveAt`; atomically reacquire a lock for every active organizer. If any organizer has a
lock for another active event, return `409 ACTIVE_EVENT_CONFLICT` and leave the event deleted with no restored locks.
Restore to ARCHIVED when `now >= archiveAt`; do not reacquire active-event locks. Repeated and concurrent deletion or
restoration requests must be idempotent and transactionally consistent.
After 30 days, a scheduled purge permanently removes event-related MongoDB records and S3 objects. Purge must be
retryable and idempotent because database and object-storage deletion are separate operations. Track progress until all
known objects and records are handled. Phase 2D enforces the restore cutoff but does not implement physical purge or S3
cleanup; those require a separate scheduled cleanup implementation after object storage is introduced.
9.3 Backups
The 30-day window is the application's soft-delete recovery period. MongoDB backups and any S3 versioned/backup copies
may retain data beyond that period. Do not promise immediate erasure from backups until backup expiry and deletion
behavior are separately designed.
9.4 Event date changes
The organizer dashboard links to /dashboard/events/[eventId]. Only the Owner can edit child name, date and timezone. Both active organizer roles can edit theme and venue on active events. Archived details are read-only.
For date or timezone edits, reject the entire patch when the resulting archive time is at or before now. Editing never archives an event or releases locks.
If the owner changes the date before archive, recalculate the archive time using the new date and timezone. Reopening or
changing an already archived event is not yet defined.
10. Email and scheduled processing
Email is included in V1 for essential invitation and reminder workflows. The delivery provider and provider-specific
implementation remain undecided. Amazon SES is not selected.
Email category Recipient Trigger
Invitation Guest/family contact Organizer chooses to send an invitation by email.
RSVP reminder Guest/family contact No RSVP by configured reminder time.
Task reminder Assigned organizer Task approaches or reaches its due date.
Essential organizer notice Relevant organizer Important event notification requiring email.
WhatsApp sharing uses a prepared share link. Automated WhatsApp Business messaging is not in V1.


## Page 12

Children's Birthday Party Management - SDD V1.0 Page 12
10.1 Scheduled jobs
Job Purpose Execution
RSVP reminder scan Find guest groups due for an RSVP reminder. EventBridge -> Lambda
Task reminder scan Find tasks due for reminders. EventBridge -> Lambda
Archive scan Archive events whose event date + 7 days has elapsed. EventBridge -> Lambda
Deletion purge scan Purge events after the 30-day recovery period. EventBridge -> Lambda
10.2 Worker and retry design
A small Lambda worker is triggered by EventBridge Scheduler and reuses shared service/repository code. Process
bounded batches and persist job state. Use a stable idempotency key (event + recipient + reminder type + reminder date)
so retries do not intentionally create duplicate reminders. Exactly-once email delivery cannot be guaranteed by the
application alone.
10.3 Provider adapter
Define a small internal EmailProvider interface, for example send(template, recipient, variables). Implement the selected
provider behind this interface. Provider choice, domain verification, sender identity, bounce handling,
unsubscribe/preferences where applicable, and delivery webhooks remain open implementation decisions.


## Page 13

Children's Birthday Party Management - SDD V1.0 Page 13
11. Security and privacy
Area V1 control
Authentication Google OAuth through Auth.js; protect organizer routes and APIs.
Authorization Backend event membership and role checks.
Invitation Long random invitation token; no guest account/OTP; rate-limit public RSVP.
Gallery Separate random gallery token; private S3; short-lived signed access.
Data minimization Public endpoints return only fields required for guest actions.
Secrets OAuth secrets, MongoDB URI and AWS credentials remain server-side.
Uploads Validate content/type/size; server-generated keys; rate limits.
Transport HTTPS for application traffic.
Children's photos Organizer control over upload and deletion; explain gallery-link sharing.
Errors Do not expose stack traces, secrets, object keys or private event data.
11.1 Shared-link risk
Because guests are not verified, possession of the invitation link grants RSVP capability. Possession of the gallery link
grants photo-view/download capability. Use high-entropy, unguessable tokens, separate invitation/gallery tokens, support
rotation/revocation, and explain link-sharing implications.
Phase 2D stores token hashes only. Invitation rotation keeps one previous token valid for 24 hours; gallery rotation
immediately invalidates the previous token. Every verification checks the versioned key registry with an uncached
primary/majority read and fails closed for revoked or unknown versions or registry errors. Only the Owner can rotate links.
11.2 Application logs and audit logs
Application logging is explicitly excluded from V1. Do not add CloudWatch Logs, application log retention or log-based
alarms as V1 requirements. Audit logging is a separate concept and has not yet been decided; do not assume it is included
or excluded.
12. Deployment and operations
 Deploy the Next.js application to AWS Amplify Hosting.
 Use MongoDB Atlas as the managed database.
 Use a private S3 bucket for photos and receipts.
 Use EventBridge Scheduler to invoke the Lambda scheduled worker.
 Configure Google OAuth redirect URLs and Auth.js secrets per environment.
 Keep development/staging/production credentials separate where practical.
12.1 Environment configuration
Setting Purpose
AUTH_SECRET Auth.js session/signing secret.
AUTH_GOOGLE_ID /
AUTH_GOOGLE_SECRET
Google OAuth client credentials.
MONGODB_URI MongoDB Atlas connection string.
S3_BUCKET_NAME Private bucket name.
AWS_REGION AWS region for S3 and scheduled worker.
EMAIL_PROVIDER_* Added after email provider selection.
APP_BASE_URL Canonical application URL for callbacks and links.


## Page 14

Children's Birthday Party Management - SDD V1.0 Page 14
12.2 Backups and operational posture
Configure MongoDB Atlas backup/restore according to the selected plan. Decide separately whether S3 versioning or
backups are required. Exact backup retention, recovery objectives and restore procedures remain open. V1 excludes
application logging; do not add it without a new product decision.
13. Non-functional requirements
Category V1 requirement
Performance Use pagination and indexes; avoid unnecessary external calls per page render.
Scalability Start with one modular Next.js app and managed services; scale tiers as usage grows.
Availability Use managed hosting, database and storage; formal SLA target TBD.
Consistency Use transactions for critical multi-document changes and unique indexes for active-event enforcement.
Security HTTPS, server-side secrets, backend authorization, private S3 and random public tokens.
Maintainability Feature modules, service layer, validation and provider adapters.
Recoverability 30-day event soft-delete window; separate backup policy.
Privacy Minimize guest API data; provide gallery-link and photo controls.
Cost Avoid always-on worker fleets, microservices, managed queues and unnecessary caching.
13.1 MVP scale assumptions
No fixed traffic, storage or concurrency targets have been provided. Choose service tiers, upload limits and rate limits for
the pilot usage expected at launch, then adjust based on real usage.
14. Explicit V1 exclusions
 Microservices, Kubernetes, Kafka and a separate Express backend.
 Redis or a dedicated caching layer.
 Application logs, CloudWatch Logs, application log retention and log-based alarms.
 Automated WhatsApp Business messaging.
 Guest accounts, passwords or OTP verification.
 Guest photo approval workflow; photos appear immediately after successful upload.
 Separate vendor management or vendor payment integration.
 Separate cake-planning module.
 Dietary requirements/allergy collection.
 Storing image bytes in MongoDB.
 Selecting an email provider before a separate decision.
Audit logs are distinct from application logs and remain undecided.


## Page 15

Children's Birthday Party Management - SDD V1.0 Page 15
15. Open decisions and assumptions
Topic Current status / decision needed
Email provider Email is in V1 for invitations and reminders; provider is not selected. Amazon SES is not selected.
Email schedule Define exact reminder timing, frequency, time zone, resend limits and preferences.
Audit logs Not decided. Application logs are excluded.
Archive boundary Resolved: 00:00 at the start of the seventh calendar day after the event date in the event timezone.
Archived event editing Decide whether an archived event can be reopened or its date changed.
Deletion and restoration Resolved: Owner may delete active or archived events; restore by `archiveAt` state, and return 409 if any active organizer lock conflicts.
Invitation/gallery link rotation Resolved: invitation previous token valid for 24 hours; gallery rotation invalidates the prior token immediately.
Deleted-event UI Define where owner sees deleted events and how restore is confirmed.
Backup retention Define MongoDB backup duration and S3 versioning/backup separately from soft-delete.
Gallery controls Link rotation is implemented in Phase 2D; independent gallery-link disablement remains open.
Photo processing Decide whether V1 creates thumbnails or serves originals initially.
Upload limits Set max file size, allowed formats and per-event upload limits.
RSVP matching Define family matching and organizer correction/merge workflow.
Pending co-organizer conflict Acceptance returns 409 ACTIVE_EVENT_CONFLICT and leaves the invitation pending if the invitee already has another active event membership.
Amplify compatibility Confirm Next.js version/features supported by selected Amplify configuration.
Auth.js session Confirm JWT versus database-backed session strategy.
15.1 Confirmed assumptions
 Children's birthday parties only.
 One active event per user across Owner and Co-organizer roles.
 One RSVP record per family.
 Anyone with the invitation link can RSVP without verification; gallery access uses a separate link.
 Guests can update RSVP until the event begins.
 Guest-uploaded photos appear immediately without approval.
 Photos remain after archive until the owner deletes them.
 After archive, existing gallery view/download remains available; new uploads and RSVP updates are disabled.
 Events archive seven days after the event date.
 Owner-deleted events are recoverable for 30 days, then purged.
 Email is in V1; provider selection is deferred.
 Application logging is excluded from V1.
End of Software Design Document
