# API Design Document

Source PDF: `API-Design.pdf`

## Page 1

Birthday Party Management — API Design V1.0 Page 1
BIRTHDAY PARTY MANAGEMENT
API DESIGN DOCUMENT
Version 1.0 | 30 November 2026 | REST API
Purpose
Defines the V1 REST API contract for the birthday party management application, covering organizer workflows, guest
RSVP, event planning, expenses, gallery uploads and background processing.
Document item Value
API base path /api/v1
Architecture Modular monolith
Frontend / backend Next.js / Node.js
Database MongoDB Atlas
Organizer authentication Auth.js with Google Sign-In
File storage Private Amazon S3 bucket
API data format JSON (except direct S3 file upload/download)
Audience Frontend and backend developers, QA, technical reviewers
Status: Initial V1 API design baseline. Endpoint contracts are proposed from the agreed product and database decisions; provider-specific
email delivery and some implementation details remain open.


## Page 2

Birthday Party Management — API Design V1.0 Page 2
1. Scope and design principles
This document describes the application-facing REST API. It does not define AWS infrastructure APIs or the internal
Auth.js OAuth callback protocol. The application is a modular monolith; modules are logical boundaries, not separate
microservices.
Principle V1 approach
Versioning All application endpoints are prefixed with /api/v1.
Authentication Organizer routes require a valid Auth.js session created through Google Sign-In.
Authorization Backend checks event membership and role on every protected operation.
Guest access Guest RSVP and gallery access use separate high-entropy event links; guests do not create accounts.
Payloads JSON request and response bodies, using ISO 8601 timestamps.
Money INR amounts are integer paise (e.g. ■100.00 = 10000 paise).
Errors Consistent JSON error envelope; no stack traces or internal details exposed.
Concurrency MongoDB transactions/atomic updates enforce membership and task-claim invariants.
Files Backend issues short-lived S3 presigned URLs after validation; bucket remains private.
2. Common API conventions
2.1 Headers
Content-Type: application/json
Accept: application/json
Authorization: Session is supplied by the Auth.js configured session mechanism
For browser clients, use the configured secure session cookie rather than manually placing session tokens in JavaScript.
State-changing cookie-authenticated requests must use the application's CSRF protection/origin checks.
2.2 Standard response shape
{
  "data": { },
  "meta": { }
}
List endpoints may return pagination metadata. Empty successful responses may use HTTP 204 where appropriate.
2.3 Error response
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request contains invalid fields.",
    "details": [
      { "field": "eventDate", "issue": "A valid future date is required." }
    ],
    "requestId": "opaque-request-reference"
  }
}
HTTP status Meaning / typical use
200 OK Successful read or update.
201 Created Resource created.
204 No Content Successful operation with no response body.
400 Bad Request Malformed request or invalid input.
401 Unauthorized Organizer session missing or invalid.
403 Forbidden Authenticated user lacks required role or permission.
404 Not Found Resource does not exist or is not visible to requester.


## Page 3

Birthday Party Management — API Design V1.0 Page 3
HTTP status Meaning / typical use
409 Conflict Business-rule conflict, duplicate active event membership, or invalid state transition.
413 Payload Too Large Upload exceeds configured size limit.
415 Unsupported
Media Type
File type is not allowed.
429 Too Many
Requests
Rate limit exceeded.
500 Internal Server
Error
Unexpected server-side failure.
3. Authentication and authorization
3.1 Organizer authentication
Google Sign-In is the only organizer authentication method in V1. Auth.js manages the sign-in/session flow. The API
obtains the organizer identity from the verified server-side session and maps it to the application's user record. The Google
provider subject is the stable external identity; email/display name alone must not be used as the primary identity.
Route Method Access Purpose
/api/auth/[...nextauth] GET/POST Public entry to Auth.js Google sign-in, callback and
sign-out routes
(Auth.js-managed).
/api/v1/me GET Organizer Return current signed-in
organizer profile and active event
membership.
3.2 Roles
Role Permissions
Owner Full event management, including owner settings, co-organizer
management and event deletion. Can permanently delete individual
gallery photos.
Co-organizer Can manage event planning, guests, tasks, expenses, schedule, gifts
and gallery operations except owner settings and deleting the event.
Cannot permanently delete gallery photos.
Guest No account. Can submit/update their family RSVP using the invitation
link and view/download gallery items using the gallery link.
Every event-scoped organizer route must verify that the signed-in user is an ACTIVE member of the event. Owner-only
routes must additionally verify role=OWNER. Do not rely on frontend hiding controls.
3.3 One active event rule
A user may participate in only one active event at a time, whether as Owner or Co-organizer. Creating an event or
activating a co-organizer membership must atomically acquire the user's active-event membership lock. Conflicts return
409 ACTIVE_EVENT_CONFLICT. Do not automatically remove the user's existing membership.
{
  "error": {
    "code": "ACTIVE_EVENT_CONFLICT",
    "message": "This organizer is already part of another active event."
  }
}
4. Endpoint catalogue
The following catalogue is the proposed V1 endpoint surface. Event-scoped endpoints use /events/{eventId}. Public guest
routes use invitation/gallery tokens and must not expose organizer-only data.

The organizer dashboard currently loads its event listing through a server-side Events Service projection after resolving
the Auth.js Google subject to the internal user ID. It does not add a separate dashboard REST endpoint. The browser uses
the existing `POST /api/v1/events/{eventId}/restore` route for Owner restoration; the route and service remain the source
of authorization, recovery-window and active-event-conflict decisions.


## Page 4

Birthday Party Management — API Design V1.0 Page 4
Module Method and endpoint Access
Profile GET /me Organizer
Events POST /events Organizer
Events GET /events/{eventId} Event member
Events PATCH /events/{eventId} Event member; Owner-only fields
restricted
Events DELETE /events/{eventId} Owner
Events POST /events/{eventId}/restore Owner; recovery window
Events POST /events/{eventId}/invitation-link Owner; rotate and return new share URL
Events POST /events/{eventId}/gallery-link Owner; rotate and return new share URL
Organizers GET /events/{eventId}/organizers Event member
Organizers POST /events/{eventId}/organizers Owner
Organizers DELETE /events/{eventId}/organizers/{membershipId} Owner
Guests GET /events/{eventId}/guests Event member
Guests POST /public/invitations/{token}/rsvp Public link
Guests GET /public/invitations/{token}/rsvp Public link; own family RSVP only
Guests PATCH /public/invitations/{token}/rsvp Public link; own family RSVP only
Tasks GET/POST /events/{eventId}/tasks Event member
Tasks GET/PATCH/DELETE /events/{eventId}/tasks/{taskId} Event member
Expenses GET/POST /events/{eventId}/expenses Event member
Expenses GET/PATCH/DELETE /events/{eventId}/expenses/{expenseId} Event member
Gifts GET/POST /events/{eventId}/return-gifts Event member
Gifts PATCH/DELETE /events/{eventId}/return-gifts/{giftId} Event member
Schedule GET/POST /events/{eventId}/schedule-items Event member
Schedule PATCH/DELETE /events/{eventId}/schedule-items/{itemId} Event member
Gallery POST /events/{eventId}/photos/upload-intents Event member
Gallery POST /events/{eventId}/photos/complete Event member
Gallery GET /events/{eventId}/photos Event member
Gallery DELETE /events/{eventId}/photos/{photoId} Owner only
Gallery GET /public/galleries/{token}/photos Public gallery link
Gallery GET /public/galleries/{token}/photos/{photoId}/download Public gallery link
Notifications GET /events/{eventId}/notifications Event member
5. Event APIs
5.1 Create event
POST /api/v1/events — Organizer. Creates an event and Owner membership. Enforces the one-active-event rule.
Requires a UUID v4 `Idempotency-Key` header. The key is scoped to the authenticated Owner and remains valid for 24 hours from record creation. Repeating the same key and request within that window returns the original sanitized event snapshot; reusing it for different details returns `409 IDEMPOTENCY_KEY_REUSED`. After 24 hours the key may be reused, even if asynchronous MongoDB TTL cleanup has not run. Replays do not return the one-time invitation/gallery URLs because raw tokens are never persisted.
{
  "childName": "Aarav",
  "eventDate": "2027-02-14",
  "timezone": "Asia/Kolkata",
  "theme": "superhero",
  "venue": {
    "name": "Community Hall",
    "address": "Coimbatore, Tamil Nadu",
    "contactName": "Venue Manager",
    "contactPhone": "+91XXXXXXXXXX",
    "mapsUrl": "https://maps.google.com/..."
  }
}


## Page 5

Birthday Party Management — API Design V1.0 Page 5
Theme IDs are `superhero` (Superhero), `princess` (Princess), `jungle_safari` (Jungle Safari), and `space_adventure` (Space Adventure). The API accepts IDs only and persists the stable ID. The supplied date may be in the past only while the calculated archive time (00:00 at the start of the seventh day after the event date in its timezone) is still later than the current time; otherwise return `400 EVENT_ALREADY_ARCHIVED`.

Response: 201 Created. Returns event ID and details, status=ACTIVE, and the invitation/gallery URLs once. The event, Owner membership, active-event lock and idempotency record are committed in one MongoDB transaction. The Owner ID is derived from the authenticated Google subject through the Users Service. Raw token values are returned only on initial creation and are never stored in plaintext. Concurrent creation that loses the active-event lock race returns `409 ACTIVE_EVENT_CONFLICT` without partial records.
5.2 Read and update event
GET /api/v1/events/{eventId} — Event member. Returns event details visible to organizers.
PATCH /api/v1/events/{eventId} — Event member. Allows updates to permitted event fields. Owner-only settings must be
separately checked. Event status and lifecycle timestamps are server-managed.
Both operations require an ACTIVE membership and return data.event with the caller's role and effective status, excluding token metadata. Missing, deleted and inaccessible events return 404. Archived events are read-only (409). Co-organizers may patch theme and individual venue fields only (403 for Owner-only fields). Date or timezone changes resulting in archiveAt <= now return 400 EVENT_ALREADY_ARCHIVED without changes.
{
  "childName": "Aarav",
  "eventDate": "2027-02-14",
  "timezone": "Asia/Kolkata",
  "theme": "space_adventure",
  "venue": { "name": "Updated Venue", "address": "Coimbatore" }
}
5.3 Delete and restore event
DELETE /api/v1/events/{eventId} — Owner only. Performs a soft delete, sets status=DELETED, deletedAt and purgeAt.
Owner may delete ACTIVE or ARCHIVED events. The operation releases event locks and updates lifecycle data in one
transaction. The event is recoverable for 30 days; repeated deletion does not extend the recovery deadline. This is not
immediate physical deletion.
POST /api/v1/events/{eventId}/restore — Owner only, within the recovery period. Re-checks the one-active-event rule for
all active event organizers when restoring as ACTIVE. Returns 409 `ACTIVE_EVENT_CONFLICT` if any organizer already
belongs to another active event; no membership or lock changes are committed. Restore as ACTIVE when `now < archiveAt`
and as ARCHIVED when `now >= archiveAt`. ARCHIVED restoration does not reacquire locks.
Events archive at 00:00 at the start of the seventh calendar day after the event date in its timezone. The scheduled job
archives events and releases locks. Access checks enforce `archiveAt <= now` even if the job has not run. Archived events
retain photos; new uploads are disabled.

POST /api/v1/events/{eventId}/invitation-link — Owner only. Rotates the invitation link and returns the new share URL
once in `data.url`, with the former token's `previousValidUntil` when applicable. The former current token remains valid
for 24 hours; any older previous token is removed.
POST /api/v1/events/{eventId}/gallery-link — Owner only. Rotates the gallery link and returns the new share URL once;
the prior token is invalid immediately.
Store token hashes only. Link responses never include hashes, key versions, or internal token metadata. Every verification
checks token status, hash, expiry, and key-version registry state using an uncached primary/majority read. Registry errors,
revoked versions, and unknown versions fail closed.
6. Organizer APIs
6.1 List organizers
GET /api/v1/events/{eventId}/organizers — Event member. Returns organizer memberships with role and status; does not
expose authentication secrets.
6.2 Add co-organizer
POST /api/v1/events/{eventId}/organizers — Owner only. Owner supplies the co-organizer's Google email. Create or reuse a PENDING membership by normalized email without looking up or linking a user account. Google sign-in alone does not accept the invitation; the invitee must explicitly accept while signed in with a verified matching Google email. Acceptance activates the membership and acquires the active-event lock transactionally. Phase 2C does not send invitation email.
{
  "email": "co.organizer@example.com"
}
Response: 201 Created with membershipId, masked/normalized email as appropriate, role=CO_ORGANIZER and
status=PENDING. Acceptance returns 409 if the invitee already belongs to another active event and leaves the invitation pending. Repeated pending invitations reuse the record; reinvitation after removal reuses the record and clears the old user ID and membership timestamps.
6.3 Remove co-organizer
DELETE /api/v1/events/{eventId}/organizers/{membershipId} — Owner only. Removes the co-organizer's active
membership and releases their active-event lock. Owner membership cannot be removed through this route.
7. Guest and RSVP APIs
7.1 Organizer guest list
GET /api/v1/events/{eventId}/guests — Event member. Returns the event's family RSVP records, with pagination and
organizer-only details.
7.2 Public RSVP
POST /api/v1/public/invitations/{token}/rsvp — Public invitation link. Creates one family RSVP or updates the existing
matching family record. No guest account, OTP or verification is required.
{
  "familyName": "Kumar",


## Page 6

Birthday Party Management — API Design V1.0 Page 6
  "contactName": "Priya",
  "response": "ATTENDING",
  "attendeeCount": 4
}
Allowed response values: ATTENDING, NOT_ATTENDING. For NOT_ATTENDING, attendeeCount should be zero. For
ATTENDING, attendeeCount must be a positive integer. Validate event state and reject RSVP changes once the event
begins.
GET /api/v1/public/invitations/{token}/rsvp — Returns only the RSVP associated with the guest's submitted family
details/session context where the implementation can safely establish it. The shared link must never return the complete
guest list.
PATCH /api/v1/public/invitations/{token}/rsvp — Updates that family RSVP until the event begins. Family-name matching
is approximate, not identity verification; organizers need a way to correct duplicate or mistaken family records.
Public RSVP endpoints must be rate-limited. Store only a hash of the high-entropy invitation token. Token
rotation invalidates the old link according to the 24-hour invitation grace period and immediate gallery-link rotation rules in section 5.3.
8. Task APIs
Method / endpoint Purpose
GET /events/{eventId}/tasks List event tasks; support status and due-date filters.
POST /events/{eventId}/tasks Create task with title, description and optional dueAt.
GET /events/{eventId}/tasks/{taskId} Get task and comments.
PATCH /events/{eventId}/tasks/{taskId} Update task fields, due date, assignment and status.
DELETE /events/{eventId}/tasks/{taskId} Delete a task.
POST /events/{eventId}/tasks/{taskId}/claim Atomically claim an unclaimed task.
POST /events/{eventId}/tasks/{taskId}/comments Add a comment; comments are text-only.
Task statuses: TODO, IN_PROGRESS, COMPLETED. Claiming must use an atomic conditional update so two organizers
cannot claim the same task at the same time. The owner can reassign tasks. Task reminders are scheduled background
jobs.
9. Expense and receipt APIs
Method / endpoint Purpose
GET /events/{eventId}/expenses List expenses and split summaries.
POST /events/{eventId}/expenses Create expense and its percentage splits atomically.
GET /events/{eventId}/expenses/{expenseId} Get expense, payer and split details.
PATCH /events/{eventId}/expenses/{expenseId} Update expense and recalculate splits.
DELETE /events/{eventId}/expenses/{expenseId} Delete expense and associated split records.
POST /events/{eventId}/expenses/{expenseId}/receipt-upload-intent Request a private S3 upload URL for receipt.
{
  "title": "Birthday cake",
  "category": "CAKE",
  "amountPaise": 600000,
  "payerUserId": "organizer-user-id",
  "paymentStatus": "PAID",
  "splits": [
    { "userId": "user-a", "percentageBasisPoints": 5000 },
    { "userId": "user-b", "percentageBasisPoints": 3000 },
    { "userId": "user-c", "percentageBasisPoints": 2000 }
  ]
}
Split percentages must total 10,000 basis points (100%). The server calculates shareAmountPaise and allocates any
rounding remainder deterministically so split amounts sum exactly to the expense total. Store amounts as integer paise.


## Page 7

Birthday Party Management — API Design V1.0 Page 7
Receipt files are private to organizers.
Expense payment status (PAID/PENDING) describes the expense payment state; split contribution/settlement tracking
must be represented separately and must not be inferred solely from that status.
10. Return-gift APIs
Method / endpoint Purpose
GET /events/{eventId}/return-gifts List return-gift items and quantities.
POST /events/{eventId}/return-gifts Create an item.
PATCH /events/{eventId}/return-gifts/{giftId} Update quantity, unit cost, purchased or distributed quantities.
DELETE /events/{eventId}/return-gifts/{giftId} Delete an item.
Fields include itemName, quantity, unitCostPaise, purchasedQuantity and distributedQuantity. Total spend is derived from
the purchased quantity and unit cost. If purchase costs are also recorded as expenses, the UI/reporting layer must avoid
counting the same cost twice.
11. Event schedule APIs
Method / endpoint Purpose
GET /events/{eventId}/schedule-items List schedule items ordered by sortOrder/startAt.
POST /events/{eventId}/schedule-items Create an item with title, startAt and endAt.
PATCH /events/{eventId}/schedule-items/{itemId} Update timing/title/order.
DELETE /events/{eventId}/schedule-items/{itemId} Delete an item.
Timestamps must include timezone/offset or be normalized consistently to UTC while retaining the event timezone for
display. Validate endAt is later than startAt.
12. Gallery and S3 upload APIs
12.1 Organizer upload flow
Uploads use a two-step flow: request an upload intent, upload directly to a private S3 object using the presigned URL, then
notify the API that upload completed. The backend validates event membership, event status, allowed file type and size
before issuing the URL.
POST /api/v1/events/{eventId}/photos/upload-intents
{
  "fileName": "party-photo.jpg",
  "contentType": "image/jpeg",
  "sizeBytes": 2450000
}
201 Created
{
  "data": {
    "uploadUrl": "short-lived-presigned-url",
    "objectKey": "birthday-photos/{eventId}/original/{photoId}.jpg",
    "photoId": "photo-id",
    "expiresAt": "2026-11-30T06:00:00Z"
  }
}
POST /api/v1/events/{eventId}/photos/complete — Verifies the uploaded object exists and records metadata in MongoDB.
Do not trust client-reported object keys or content type without server-side verification.
GET /api/v1/events/{eventId}/photos — Organizer gallery list.
12.2 Public gallery
GET /api/v1/public/galleries/{token}/photos — Lists photos available to anyone with the gallery link.


## Page 8

Birthday Party Management — API Design V1.0 Page 8
GET /api/v1/public/galleries/{token}/photos/{photoId}/download — Returns a short-lived download URL or redirects to a
signed URL. The S3 bucket itself remains private.
Gallery token is separate from invitation token, stored hashed, high entropy, and should support revocation/rotation. Public
gallery responses must not include uploader email, internal S3 keys or organizer-only data.
12.3 Individual photo deletion
DELETE /api/v1/events/{eventId}/photos/{photoId} — Owner only. Permanently deletes the original and thumbnail objects
from S3 and removes the MongoDB photo record. Co-organizers cannot use this endpoint. Archived events still allow
Owner photo deletion.
The operation must handle partial failure safely: if S3 deletion fails, retain the database record and retry; do not report
success while the objects remain. Event-level permanent purge also removes all remaining event photos and receipt
objects.
13. Notifications and background jobs
GET /api/v1/events/{eventId}/notifications — Event member. Returns notification delivery status relevant to the event; do
not expose sensitive provider credentials or full provider responses.
V1 notifications include essential invitation/reminder emails, RSVP reminders to nonresponders, and task deadline
reminders. Email provider is not selected yet; Amazon SES is not assumed.
Scheduled work is handled by EventBridge Scheduler and AWS Lambda (or equivalent scheduled AWS execution), not an
in-process cron running on every app instance. Jobs include RSVP reminders, task reminders, event archiving and
deletion purge. Jobs must be idempotent and retry-safe.
Notification delivery records are operational state for the notification feature; they are not application logs. Application
logging functionality is excluded from V1.
14. Validation and business rules
Area Validation / rule
Event date Valid date; timezone must be a supported IANA timezone identifier.
Event lifecycle ACTIVE, ARCHIVED, DELETED transitions are server-controlled.
Active membership A user can have only one active event membership across Owner and Co-organizer roles.
Co-organizer Only Owner can add/remove co-organizers; an invitee with a matching verified Google email must explicitly
accept before pending membership activates.
RSVP One record per family per event; duplicate submission updates the record.
RSVP cutoff Guest changes stop when the event begins.
Tasks Status must be TODO, IN_PROGRESS or COMPLETED; claim must be atomic.
Expense splits Basis points total 10,000; calculated split amounts sum exactly to total.
Files Allowlist MIME types and enforce configured size limits; verify actual uploaded object.
Gallery Anyone with valid gallery link can view/download; uploads stop after archive.
Photo deletion Only Owner can permanently delete an individual gallery photo.
Deleted event Recoverable for 30 days; after that background purge removes database and S3 data.
15. Security requirements
 Require server-side session validation on all organizer endpoints.
 Enforce role checks and event membership checks for every event-scoped operation.
 Store invitation and gallery token hashes, never raw tokens.
 Use separate invitation and gallery tokens; support revocation/rotation.
 Rate-limit public RSVP and gallery endpoints where appropriate.
 Keep S3 buckets private; use short-lived presigned URLs.


## Page 9

Birthday Party Management — API Design V1.0 Page 9
 Validate file size, extension, MIME type and actual object metadata.
 Avoid exposing internal S3 keys, organizer email addresses or guest lists publicly.
 Apply CSRF/origin protections to cookie-authenticated state-changing requests.
 Return generic authorization failures where resource existence could otherwise be disclosed.
16. Out of scope for V1
The following are not part of this API baseline: email/password authentication, guest accounts/OTP, automated WhatsApp
Business messaging, vendor management/payment integration, dietary/allergy profiles, application logging, microservices,
and an email-provider-specific API contract. Email delivery itself is in scope, but provider selection remains open.
17. Open implementation decisions
Decision Current position
Email provider Not selected; essential invitation and reminder emails are in V1.
Auth.js session strategy Not finalized. JWT sessions with custom MongoDB user records are a lightweight option;
adapter use requires its expected schema.
Upload limits and MIME allowlist Must be set before implementation.
Public RSVP family matching Approximate family-name matching is accepted; exact correction/merge UX needs
implementation detail.
Expense settlement semantics Expense Paid/Pending versus each organizer's split contribution should be represented clearly;
settlement workflow not finalized.
Pagination standard Choose a consistent cursor or page-based approach before implementation.
Photo deletion retry Use retry-safe deletion handling if S3 deletion partially fails.
18. Example event resource
{
  "data": {
    "id": "event_123",
    "ownerId": "user_456",
    "childName": "Aarav",
    "eventDate": "2027-02-14",
    "timezone": "Asia/Kolkata",
    "theme": "superhero",
    "venue": {
      "name": "Community Hall",
      "address": "Coimbatore, Tamil Nadu"
    },
    "status": "ACTIVE",
    "createdAt": "2026-11-30T05:30:00Z",
    "updatedAt": "2026-11-30T05:30:00Z"
  }
}
This document is the V1 API design baseline and should be kept aligned with the SDD and database design as
implementation details are finalized.
