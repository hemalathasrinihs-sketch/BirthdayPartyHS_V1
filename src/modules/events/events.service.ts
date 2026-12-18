import { ObjectId, ReadPreference, type ClientSession, type Db } from "mongodb";
import {
  deleteActiveEventMembershipsByEvent,
  findActiveEventMembershipsByEvent,
  findActiveEventMembershipsByUser,
  findEventMembersByEvent,
  findEventMemberByEventAndUser,
  updateEventMember,
  insertActiveEventMembership,
  insertEventMember,
  type EventMemberRole,
} from "@/modules/memberships/memberships.repository";
import {
  createEventSchema,
  eventPatchSchema,
  eventIdSchema,
  idempotencyKeySchema,
} from "@/modules/events/events.schemas";
import {
  EVENT_CREATION_IDEMPOTENCY_RETENTION_MS,
  deleteExpiredEventCreationIdempotencyRecord,
  findEventCreationIdempotencyRecord,
  hashCanonicalEventCreationRequest,
  insertEventCreationIdempotencyRecord,
} from "@/modules/events/event-creation-idempotency.repository";
import {
  findEventById,
  findEventByIdAndOwner,
  findEventsDueForArchive,
  insertEvent,
  updateEventIfStatus,
} from "@/modules/events/events.repository";
import { normalizedMembershipEmailSchema } from "@/modules/memberships/memberships.schemas";
import type {
  CreateEventInput,
  EventCreationResponse,
  EventDocument,
} from "@/modules/events/events.types";
import { toEventVenueApiFields, toEventVenueDocumentFields } from "@/modules/events/events.types";
import { getOrganizerProfileByGoogleSubject } from "@/modules/users/users.service";
import {
  getConfiguredEventTokenKeyring,
  generateEventToken,
  hashEventToken,
  verifyEventToken,
} from "@/server/security/event-tokens";
import type { EventTokenMetadata, EventTokenPurpose } from "@/server/security/event-tokens";
import { getServerEnv } from "@/server/config/env";
import { getDatabase, withMongoTransaction } from "@/server/db/mongodb";
import { getEventArchiveAt } from "@/server/time/event-lifecycle";

export class EventServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type TxDatabase = Parameters<Parameters<typeof withMongoTransaction>[0]>[0];
const RECOVERY_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

function assertValidNow(now: Date): void {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new EventServiceError("INVALID_TIME", "The event operation time is invalid.");
  }
}

function asObjectId(id: string): ObjectId {
  if (!ObjectId.isValid(id))
    throw new EventServiceError("USER_INVARIANT", "The organizer record has an invalid ID.");
  return new ObjectId(id);
}

function parseEventId(eventId: string): ObjectId {
  return new ObjectId(eventIdSchema.parse(eventId));
}

async function getOwnerId(googleSubject: string): Promise<ObjectId> {
  const profile = await getOrganizerProfileByGoogleSubject(googleSubject);
  if (!profile)
    throw new EventServiceError("USER_NOT_FOUND", "Authenticated organizer was not found.");
  return asObjectId(profile.id);
}

type CreateEventResult = {
  response: EventCreationResponse;
  status: 200 | 201;
  replayed: boolean;
};

function canonicalCreateEventRequest(event: CreateEventInput): string {
  return JSON.stringify({
    childName: event.childName,
    eventDate: event.eventDate,
    timezone: event.timezone,
    theme: event.theme,
    ...(event.venue
      ? {
          venue: {
            name: event.venue.name,
            address: event.venue.address,
            contactName: event.venue.contactName,
            contactPhone: event.venue.contactPhone,
            mapsUrl: event.venue.mapsUrl,
          },
        }
      : {}),
  });
}

function idempotentReplay(
  record: Awaited<ReturnType<typeof findEventCreationIdempotencyRecord>>,
  requestHash: string,
  now: Date,
): CreateEventResult | null {
  if (!record) return null;
  if (!(record.expiresAt instanceof Date) || !Number.isFinite(record.expiresAt.getTime())) {
    throw new EventServiceError("IDEMPOTENCY_INVARIANT", "The event request record is invalid.");
  }
  if (record.expiresAt.getTime() <= now.getTime()) return null;
  if (record.requestHash !== requestHash) {
    throw new EventServiceError(
      "IDEMPOTENCY_KEY_REUSED",
      "This request key was already used for different event details.",
    );
  }
  return { response: record.responseSnapshot, status: 200, replayed: true };
}

function isDuplicateKeyError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === 11000);
}

/** Creates the event and all Owner/active-membership records as one transaction. */
export async function createEvent(
  input: { googleSubject: string; idempotencyKey: string; event: unknown },
  now = new Date(),
): Promise<CreateEventResult> {
  assertValidNow(now);
  const eventInput = createEventSchema.parse(input.event);
  const idempotencyKey = idempotencyKeySchema.parse(input.idempotencyKey);
  const archiveAt = getEventArchiveAt(eventInput.eventDate, eventInput.timezone);

  const profile = await getOrganizerProfileByGoogleSubject(input.googleSubject);
  if (!profile)
    throw new EventServiceError("USER_NOT_FOUND", "Authenticated organizer was not found.");
  const ownerId = asObjectId(profile.id);
  const ownerEmail = normalizedMembershipEmailSchema.parse(profile.email);
  const requestHash = hashCanonicalEventCreationRequest(canonicalCreateEventRequest(eventInput));
  const database = await getDatabase();

  const priorRecord = await findEventCreationIdempotencyRecord(database, ownerId, idempotencyKey);
  const priorReplay = idempotentReplay(priorRecord, requestHash, now);
  if (priorReplay) return priorReplay;

  if (archiveAt.getTime() <= now.getTime()) {
    throw new EventServiceError(
      "EVENT_ALREADY_ARCHIVED",
      "Choose an event date whose archive time is still in the future.",
    );
  }

  const eventId = new ObjectId();
  const keyring = getConfiguredEventTokenKeyring();
  const [invitation, gallery] = await Promise.all([
    generateEventToken(database, keyring, {
      eventId: eventId.toHexString(),
      purpose: "invitation",
      tokenVersion: 1,
    }),
    generateEventToken(database, keyring, {
      eventId: eventId.toHexString(),
      purpose: "gallery",
      tokenVersion: 1,
    }),
  ]);
  const venue = eventInput.venue ? toEventVenueDocumentFields(eventInput.venue) : undefined;
  const responseSnapshot = {
    event: {
      id: eventId.toHexString(),
      childName: eventInput.childName,
      eventDate: eventInput.eventDate,
      timezone: eventInput.timezone,
      theme: eventInput.theme,
      ...(eventInput.venue ? { venue: eventInput.venue } : {}),
      status: "ACTIVE" as const,
    },
  };

  try {
    const response = await withMongoTransaction(async (transactionDatabase, session) => {
      const concurrentRecord = await findEventCreationIdempotencyRecord(
        transactionDatabase,
        ownerId,
        idempotencyKey,
        session,
      );
      const concurrentReplay = idempotentReplay(concurrentRecord, requestHash, now);
      if (concurrentReplay) return concurrentReplay;
      if (concurrentRecord) {
        await deleteExpiredEventCreationIdempotencyRecord(
          transactionDatabase,
          ownerId,
          idempotencyKey,
          now,
          session,
        );
      }

      const existingLocks = await findActiveEventMembershipsByUser(
        transactionDatabase,
        ownerId,
        session,
      );
      if (existingLocks.length) {
        throw new EventServiceError(
          "ACTIVE_EVENT_CONFLICT",
          "You already belong to an active event.",
        );
      }

      await insertEvent(
        transactionDatabase,
        {
          _id: eventId,
          ownerId,
          childName: eventInput.childName,
          eventDate: eventInput.eventDate,
          timezone: eventInput.timezone,
          theme: eventInput.theme,
          ...(venue ? { venue } : {}),
          status: "ACTIVE",
          invitationTokens: [
            {
              hash: invitation.metadata.hash,
              keyVersion: invitation.metadata.keyVersion,
              tokenVersion: invitation.metadata.tokenVersion,
              status: "CURRENT",
              validUntil: null,
            },
          ],
          galleryTokens: [
            {
              hash: gallery.metadata.hash,
              keyVersion: gallery.metadata.keyVersion,
              tokenVersion: gallery.metadata.tokenVersion,
            },
          ],
          archiveAt,
          archivedAt: null,
          deletedAt: null,
          purgeAt: null,
          createdAt: now,
          updatedAt: now,
        },
        session,
      );
      await insertEventMember(
        transactionDatabase,
        {
          eventId,
          userId: ownerId,
          email: ownerEmail,
          role: "OWNER",
          status: "ACTIVE",
          invitedAt: null,
          joinedAt: now,
          removedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        session,
      );
      await insertActiveEventMembership(
        transactionDatabase,
        { userId: ownerId, eventId, role: "OWNER", createdAt: now },
        session,
      );
      await insertEventCreationIdempotencyRecord(
        transactionDatabase,
        {
          ownerId,
          rawKey: idempotencyKey,
          canonicalRequest: canonicalCreateEventRequest(eventInput),
          eventId,
          responseSnapshot,
          createdAt: now,
          expiresAt: new Date(now.getTime() + EVENT_CREATION_IDEMPOTENCY_RETENTION_MS),
        },
        session,
      );

      return {
        response: {
          ...responseSnapshot,
          invitationUrl: toLinkUrl("invitation", invitation.token),
          galleryUrl: toLinkUrl("gallery", gallery.token),
        },
        status: 201 as const,
        replayed: false,
      };
    });
    return response;
  } catch (error) {
    if (
      !isDuplicateKeyError(error) &&
      !(error instanceof EventServiceError && error.code === "ACTIVE_EVENT_CONFLICT")
    ) {
      throw error;
    }
    const currentDatabase = await getDatabase();
    const committedRecord = await findEventCreationIdempotencyRecord(
      currentDatabase,
      ownerId,
      idempotencyKey,
    );
    const committedReplay = idempotentReplay(committedRecord, requestHash, now);
    if (committedReplay) return committedReplay;

    const locks = await findActiveEventMembershipsByUser(currentDatabase, ownerId);
    if (locks.length) {
      throw new EventServiceError(
        "ACTIVE_EVENT_CONFLICT",
        "You already belong to an active event.",
      );
    }
    throw error;
  }
}

async function requireOwnedEvent(
  database: TxDatabase,
  eventId: string,
  ownerId: ObjectId,
  session: ClientSession,
): Promise<EventDocument> {
  const event = await findEventByIdAndOwner(database, eventId, ownerId, session);
  if (!event)
    throw new EventServiceError("EVENT_NOT_FOUND", "The event was not found for this Owner.");
  return event;
}

type OrganizerLock = { userId: ObjectId; role: EventMemberRole };

async function getActiveOrganizers(
  database: Db,
  eventId: ObjectId,
  session: ClientSession,
  ownerId: ObjectId,
): Promise<OrganizerLock[]> {
  const members = await findEventMembersByEvent(database, eventId, session);
  const active = members.filter((member) => member.status === "ACTIVE");
  const owners = active.filter((member) => member.role === "OWNER");
  if (owners.length !== 1 || !owners[0].userId || !owners[0].userId.equals(ownerId)) {
    throw new EventServiceError("EVENT_MEMBERSHIP_INVARIANT", "Event Owner membership is invalid.");
  }
  const organizers: OrganizerLock[] = [];
  const seen = new Set<string>();
  for (const member of active) {
    if (!member.userId)
      throw new EventServiceError(
        "EVENT_MEMBERSHIP_INVARIANT",
        "An active organizer has no user ID.",
      );
    if (member.role !== "OWNER" && member.role !== "CO_ORGANIZER")
      throw new EventServiceError(
        "EVENT_MEMBERSHIP_INVARIANT",
        "An active organizer role is invalid.",
      );
    const userKey = member.userId.toHexString();
    if (seen.has(userKey))
      throw new EventServiceError(
        "EVENT_MEMBERSHIP_INVARIANT",
        "An organizer has duplicate event memberships.",
      );
    seen.add(userKey);
    organizers.push({ userId: member.userId, role: member.role });
  }
  return organizers;
}

async function releaseEventLocks(
  database: Db,
  eventId: ObjectId,
  organizers: OrganizerLock[],
  session: ClientSession,
): Promise<void> {
  const locks = await findActiveEventMembershipsByEvent(database, eventId, session);
  if (
    locks.length !== organizers.length ||
    organizers.some(
      (organizer) =>
        locks.filter((lock) => lock.userId.equals(organizer.userId) && lock.role === organizer.role)
          .length !== 1,
    )
  ) {
    throw new EventServiceError(
      "ACTIVE_MEMBERSHIP_INVARIANT",
      "Event organizer locks do not match active memberships.",
    );
  }
  const deleted = await deleteActiveEventMembershipsByEvent(database, eventId, session);
  if (deleted !== locks.length)
    throw new EventServiceError(
      "ACTIVE_MEMBERSHIP_INVARIANT",
      "Event locks changed during release.",
    );
}

async function restoreStateAfterConflict(
  eventId: ObjectId,
  ownerId: ObjectId,
  now: Date,
): Promise<EventDocument | null> {
  const database = await getDatabase();
  const event = await findEventByIdAndOwner(database, eventId.toHexString(), ownerId);
  if (!event || event.status === "DELETED") return null;
  if (!(event.archiveAt instanceof Date) || !Number.isFinite(event.archiveAt.getTime()))
    return null;
  if (event.status === "ARCHIVED") {
    if (now.getTime() < event.archiveAt.getTime()) return null;
    const locks = await findActiveEventMembershipsByEvent(database, eventId);
    if (locks.length === 0) return event;
    return null;
  }
  if (event.status !== "ACTIVE") return null;
  if (now.getTime() >= event.archiveAt.getTime()) return null;
  const members = await findEventMembersByEvent(database, eventId);
  const active = members.filter((member) => member.status === "ACTIVE");
  const locks = await findActiveEventMembershipsByEvent(database, eventId);
  if (
    locks.length !== active.length ||
    active.some(
      (member) =>
        !member.userId ||
        locks.filter((lock) => lock.userId.equals(member.userId!) && lock.role === member.role)
          .length !== 1,
    )
  )
    return null;
  return event;
}

export async function archiveEventIfDue(eventId: string, now = new Date()): Promise<boolean> {
  assertValidNow(now);
  const id = parseEventId(eventId);
  return withMongoTransaction(async (database, session) => {
    const event = await findEventById(database, id.toHexString(), session);
    if (!event || event.status !== "ACTIVE") return false;
    if (
      !(event.archiveAt instanceof Date) ||
      !Number.isFinite(event.archiveAt.getTime()) ||
      event.archiveAt.getTime() > now.getTime()
    ) {
      return false;
    }
    const organizers = await getActiveOrganizers(database, id, session, event.ownerId);
    await releaseEventLocks(database, id, organizers, session);
    if (
      !(await updateEventIfStatus(
        database,
        id.toHexString(),
        "ACTIVE",
        { status: "ARCHIVED", archivedAt: now },
        session,
        now,
      ))
    ) {
      throw new EventServiceError("EVENT_CHANGED", "The event changed during archival.");
    }
    return true;
  });
}

export async function archiveDueEvents(now = new Date(), batchSize = 100) {
  assertValidNow(now);
  const database = await getDatabase();
  const due = await findEventsDueForArchive(database, now, batchSize);
  let archived = 0;
  for (const event of due) {
    if (await archiveEventIfDue(event._id.toHexString(), now)) archived += 1;
  }
  return { scanned: due.length, archived };
}

export async function deleteEvent(
  input: { eventId: string; googleSubject: string },
  now = new Date(),
): Promise<EventDocument> {
  assertValidNow(now);
  const id = parseEventId(input.eventId);
  const ownerId = await getOwnerId(input.googleSubject);
  try {
    return await withMongoTransaction(async (database, session) => {
      const event = await requireOwnedEvent(database, input.eventId, ownerId, session);
      if (event.status === "DELETED") {
        const locks = await findActiveEventMembershipsByEvent(database, id, session);
        if (locks.length)
          throw new EventServiceError(
            "ACTIVE_MEMBERSHIP_INVARIANT",
            "A deleted event still has active-event locks.",
          );
        return event;
      }
      if (event.status !== "ACTIVE" && event.status !== "ARCHIVED")
        throw new EventServiceError(
          "EVENT_STATE_INVALID",
          "The event cannot be deleted in its current state.",
        );
      if (event.status === "ACTIVE") {
        const organizers = await getActiveOrganizers(database, id, session, ownerId);
        await releaseEventLocks(database, id, organizers, session);
      } else {
        const orphanLocks = await findActiveEventMembershipsByEvent(database, id, session);
        if (orphanLocks.length) await deleteActiveEventMembershipsByEvent(database, id, session);
      }
      const deletedAt = now;
      const purgeAt = new Date(now.getTime() + RECOVERY_PERIOD_MS);
      if (
        !(await updateEventIfStatus(
          database,
          input.eventId,
          event.status,
          { status: "DELETED", deletedAt, purgeAt },
          session,
          now,
        ))
      ) {
        throw new EventServiceError("EVENT_CHANGED", "The event changed during deletion.");
      }
      return { ...event, status: "DELETED", deletedAt, purgeAt, updatedAt: now };
    });
  } catch (error) {
    const database = await getDatabase();
    const committed = await findEventByIdAndOwner(database, id.toHexString(), ownerId);
    if (committed?.status === "DELETED") {
      const locks = await findActiveEventMembershipsByEvent(database, id);
      if (!locks.length) return committed;
      throw new EventServiceError(
        "ACTIVE_MEMBERSHIP_INVARIANT",
        "A deleted event still has active-event locks.",
      );
    }
    throw error;
  }
}

export async function restoreEvent(
  input: { eventId: string; googleSubject: string },
  now = new Date(),
): Promise<EventDocument> {
  assertValidNow(now);
  const id = parseEventId(input.eventId);
  const ownerId = await getOwnerId(input.googleSubject);
  try {
    return await withMongoTransaction(async (database, session) => {
      const event = await requireOwnedEvent(database, input.eventId, ownerId, session);
      if (event.status !== "DELETED")
        throw new EventServiceError("EVENT_NOT_DELETED", "The event is not deleted.");
      if (
        !(event.deletedAt instanceof Date) ||
        !Number.isFinite(event.deletedAt.getTime()) ||
        !(event.purgeAt instanceof Date) ||
        !Number.isFinite(event.purgeAt.getTime()) ||
        event.deletedAt.getTime() > now.getTime() ||
        now.getTime() >= event.purgeAt.getTime() ||
        now.getTime() - event.deletedAt.getTime() >= RECOVERY_PERIOD_MS
      ) {
        throw new EventServiceError(
          "RESTORE_WINDOW_EXPIRED",
          "The 30-day recovery period has expired.",
        );
      }
      if (!(event.archiveAt instanceof Date) || !Number.isFinite(event.archiveAt.getTime()))
        throw new EventServiceError(
          "EVENT_LIFECYCLE_INVARIANT",
          "The event archive time is invalid.",
        );
      const existingEventLocks = await findActiveEventMembershipsByEvent(database, id, session);
      if (existingEventLocks.length)
        throw new EventServiceError(
          "ACTIVE_MEMBERSHIP_INVARIANT",
          "A deleted event still has active-event locks.",
        );
      const nextStatus = now.getTime() < event.archiveAt.getTime() ? "ACTIVE" : "ARCHIVED";
      if (nextStatus === "ACTIVE") {
        const organizers = await getActiveOrganizers(database, id, session, ownerId);
        for (const organizer of organizers) {
          const locks = await findActiveEventMembershipsByUser(database, organizer.userId, session);
          if (locks.length && locks.some((lock) => !lock.eventId.equals(id))) {
            throw new EventServiceError(
              "ACTIVE_EVENT_CONFLICT",
              "An event organizer already belongs to another active event.",
            );
          }
          if (locks.length)
            throw new EventServiceError(
              "ACTIVE_MEMBERSHIP_INVARIANT",
              "A deleted event already has an active-event lock.",
            );
        }
        for (const organizer of organizers) {
          await insertActiveEventMembership(
            database,
            { userId: organizer.userId, eventId: id, role: organizer.role, createdAt: now },
            session,
          );
        }
      }
      if (
        !(await updateEventIfStatus(
          database,
          input.eventId,
          "DELETED",
          {
            status: nextStatus,
            deletedAt: null,
            purgeAt: null,
            ...(nextStatus === "ARCHIVED" && !event.archivedAt ? { archivedAt: now } : {}),
          },
          session,
          now,
        ))
      ) {
        throw new EventServiceError("EVENT_CHANGED", "The event changed during restoration.");
      }
      return {
        ...event,
        status: nextStatus,
        ...(nextStatus === "ARCHIVED" && !event.archivedAt ? { archivedAt: now } : {}),
        deletedAt: null,
        purgeAt: null,
        updatedAt: now,
      };
    });
  } catch (error) {
    const committed = await restoreStateAfterConflict(id, ownerId, now);
    if (committed) return committed;
    if (error && typeof error === "object" && "code" in error && error.code === 11000) {
      const database = await getDatabase();
      const event = await findEventByIdAndOwner(database, id.toHexString(), ownerId);
      if (event?.status === "DELETED") {
        const members = await findEventMembersByEvent(database, id);
        for (const member of members.filter((candidate) => candidate.status === "ACTIVE")) {
          if (!member.userId) continue;
          const locks = await findActiveEventMembershipsByUser(database, member.userId);
          if (locks.some((lock) => !lock.eventId.equals(id))) {
            throw new EventServiceError(
              "ACTIVE_EVENT_CONFLICT",
              "An event organizer already belongs to another active event.",
            );
          }
        }
      }
    }
    throw error;
  }
}

function nextVersion(tokens: Array<{ tokenVersion: number }>): number {
  const version = tokens.reduce((highest, token) => Math.max(highest, token.tokenVersion), 0) + 1;
  if (!Number.isSafeInteger(version))
    throw new EventServiceError("TOKEN_VERSION_EXHAUSTED", "The event link cannot be rotated.");
  return version;
}

async function ownedNonDeletedEvent(
  database: TxDatabase,
  eventId: string,
  ownerId: ObjectId,
  session: ClientSession,
  now: Date,
  requireActive: boolean,
) {
  const event = await requireOwnedEvent(database, eventId, ownerId, session);
  if (event.status === "DELETED")
    throw new EventServiceError("EVENT_NOT_AVAILABLE", "Deleted event links cannot be changed.");
  if (
    event.status === "ACTIVE" &&
    (!(event.archiveAt instanceof Date) || !Number.isFinite(event.archiveAt.getTime()))
  ) {
    throw new EventServiceError("EVENT_LIFECYCLE_INVARIANT", "The event archive time is invalid.");
  }
  if (
    requireActive &&
    (event.status !== "ACTIVE" || (event.archiveAt as Date).getTime() <= now.getTime())
  ) {
    throw new EventServiceError("EVENT_NOT_ACTIVE", "The event is not active.");
  }
  return event;
}

function toLinkUrl(purpose: EventTokenPurpose, token: string): string {
  const { APP_BASE_URL } = getServerEnv();
  const base = APP_BASE_URL.replace(/\/$/, "");
  const path =
    purpose === "invitation" ? "/api/v1/public/invitations/" : "/api/v1/public/galleries/";
  const suffix = purpose === "invitation" ? "/rsvp" : "/photos";
  return `${base}${path}${encodeURIComponent(token)}${suffix}`;
}

export async function rotateInvitationLink(
  input: { eventId: string; googleSubject: string },
  now = new Date(),
) {
  assertValidNow(now);
  const ownerId = await getOwnerId(input.googleSubject);
  const keyring = getConfiguredEventTokenKeyring();
  return withMongoTransaction(async (database, session) => {
    const event = await ownedNonDeletedEvent(database, input.eventId, ownerId, session, now, true);
    const tokenVersion = nextVersion(event.invitationTokens);
    const generated = await generateEventToken(database, keyring, {
      eventId: event._id.toHexString(),
      purpose: "invitation",
      tokenVersion,
    });
    const previous = event.invitationTokens.find((token) => token.status === "CURRENT");
    const validUntil = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const invitationTokens = [
      ...(previous ? [{ ...previous, status: "PREVIOUS" as const, validUntil }] : []),
      {
        hash: generated.metadata.hash,
        keyVersion: generated.metadata.keyVersion,
        tokenVersion: generated.metadata.tokenVersion,
        status: "CURRENT" as const,
        validUntil: null,
      },
    ];
    if (
      !(await updateEventIfStatus(
        database,
        input.eventId,
        event.status,
        { invitationTokens },
        session,
        now,
      ))
    ) {
      throw new EventServiceError("EVENT_CHANGED", "The event changed during link rotation.");
    }
    return {
      url: toLinkUrl("invitation", generated.token),
      previousValidUntil: previous ? validUntil : null,
    };
  });
}

export async function rotateGalleryLink(
  input: { eventId: string; googleSubject: string },
  now = new Date(),
) {
  assertValidNow(now);
  const ownerId = await getOwnerId(input.googleSubject);
  const keyring = getConfiguredEventTokenKeyring();
  return withMongoTransaction(async (database, session) => {
    const event = await ownedNonDeletedEvent(database, input.eventId, ownerId, session, now, false);
    const tokenVersion = nextVersion(event.galleryTokens);
    const generated = await generateEventToken(database, keyring, {
      eventId: event._id.toHexString(),
      purpose: "gallery",
      tokenVersion,
    });
    if (
      !(await updateEventIfStatus(
        database,
        input.eventId,
        event.status,
        {
          galleryTokens: [
            {
              hash: generated.metadata.hash,
              keyVersion: generated.metadata.keyVersion,
              tokenVersion: generated.metadata.tokenVersion,
            },
          ],
        },
        session,
        now,
      ))
    ) {
      throw new EventServiceError("EVENT_CHANGED", "The event changed during link rotation.");
    }
    return { url: toLinkUrl("gallery", generated.token) };
  });
}

async function verifyToken(token: string, purpose: EventTokenPurpose, now: Date) {
  assertValidNow(now);
  let hash: string;
  try {
    hash = hashEventToken(token);
  } catch {
    return null;
  }
  const database = await getDatabase();
  const event = await database
    .collection<EventDocument>("events", { readPreference: ReadPreference.primary })
    .findOne(
      {
        status: { $in: ["ACTIVE", "ARCHIVED"] },
        [`${purpose === "invitation" ? "invitationTokens" : "galleryTokens"}.hash`]: hash,
      },
      { readPreference: ReadPreference.primary, readConcern: { level: "majority" } },
    );
  if (!event) return null;
  if (
    event.status === "ACTIVE" &&
    (!(event.archiveAt instanceof Date) || !Number.isFinite(event.archiveAt.getTime()))
  ) {
    return null;
  }
  if (purpose === "invitation") {
    if (
      event.status !== "ACTIVE" ||
      !(event.archiveAt instanceof Date) ||
      !Number.isFinite(event.archiveAt.getTime()) ||
      event.archiveAt.getTime() <= now.getTime()
    ) {
      return null;
    }
  }
  const tokenSet = purpose === "invitation" ? event.invitationTokens : event.galleryTokens;
  const metadata = tokenSet.find((candidate) => candidate.hash === hash);
  if (!metadata) return null;
  const verificationMetadata: EventTokenMetadata = {
    eventId: event._id.toHexString(),
    purpose,
    ...metadata,
  };
  if (
    !(await verifyEventToken(
      database,
      getConfiguredEventTokenKeyring(),
      token,
      verificationMetadata,
      now,
    ))
  )
    return null;
  return { event, purpose };
}

export async function verifyInvitationToken(token: string, now = new Date()) {
  return verifyToken(token, "invitation", now);
}

export async function verifyGalleryToken(token: string, now = new Date()) {
  return verifyToken(token, "gallery", now);
}

type EventAccess = { eventId: string; googleSubject: string };

async function readOrganizerEvent(
  db: Db,
  session: ClientSession,
  id: ObjectId,
  userId: ObjectId,
  now: Date,
) {
  assertValidNow(now);
  const event = await findEventById(db, id.toHexString(), session);
  const member = await findEventMemberByEventAndUser(db, id, userId, session);
  if (
    !event ||
    event.status === "DELETED" ||
    member?.status !== "ACTIVE" ||
    member.role !== (event.ownerId.equals(userId) ? "OWNER" : "CO_ORGANIZER")
  )
    throw new EventServiceError("EVENT_NOT_FOUND", "Event not found.");
  if (
    event.status === "ACTIVE" &&
    (!(event.archiveAt instanceof Date) || !Number.isFinite(event.archiveAt.getTime()))
  )
    throw new EventServiceError("EVENT_LIFECYCLE_INVARIANT", "Invalid event archive time.");
  const active = event.status === "ACTIVE" && event.archiveAt! > now;
  return { event, member, active };
}

function details(event: EventDocument, role: EventMemberRole, active: boolean) {
  const { childName, eventDate, timezone, theme, venue } = event;
  return {
    id: event._id.toHexString(),
    childName,
    eventDate,
    timezone,
    theme,
    role,
    status: active ? "ACTIVE" : "ARCHIVED",
    venue: venue && toEventVenueApiFields(venue),
  };
}

export async function getEventDetails(input: EventAccess, now?: Date) {
  const id = parseEventId(input.eventId);
  const userId = await getOwnerId(input.googleSubject);
  return withMongoTransaction(async (db, session) => {
    const { event, member, active } = await readOrganizerEvent(
      db,
      session,
      id,
      userId,
      now ?? new Date(),
    );
    return details(event, member.role, active);
  });
}

export async function patchEvent(input: EventAccess & { patch: unknown }, at?: Date) {
  const id = parseEventId(input.eventId);
  const { venue, ...fields } = eventPatchSchema.parse(input.patch);
  const userId = await getOwnerId(input.googleSubject);
  return withMongoTransaction(async (db, session) => {
    const now = at ?? new Date();
    const { event, member, active } = await readOrganizerEvent(db, session, id, userId, now);
    if (!active) throw new EventServiceError("EVENT_NOT_ACTIVE", "Archived events are read-only.");
    if (member.role !== "OWNER" && Object.keys(fields).some((key) => key !== "theme"))
      throw new EventServiceError(
        "FORBIDDEN",
        "Only the owner can change the child name, date or timezone.",
      );
    const update = {
      ...fields,
      ...(venue && { venue: { ...event.venue, ...toEventVenueDocumentFields(venue) } }),
    };
    const archiveAt =
      fields.eventDate || fields.timezone
        ? getEventArchiveAt(fields.eventDate ?? event.eventDate, fields.timezone ?? event.timezone)
        : event.archiveAt!;
    if (archiveAt <= now)
      throw new EventServiceError(
        "EVENT_ALREADY_ARCHIVED",
        "Choose a birthday date and timezone whose archive time is still in the future.",
      );
    // A same-millisecond no-op cannot detect a concurrent removal or lifecycle change.
    // Ensure both writes advance updatedAt, without changing the lifecycle clock.
    const nextTimestamp = (previous: Date) =>
      previous >= now ? new Date(previous.getTime() + 1) : now;
    if (
      !(await updateEventMember(
        db,
        member._id,
        { status: "ACTIVE" },
        session,
        nextTimestamp(member.updatedAt),
      )) ||
      !(await updateEventIfStatus(
        db,
        input.eventId,
        "ACTIVE",
        { ...update, archiveAt },
        session,
        nextTimestamp(event.updatedAt),
      ))
    )
      throw new EventServiceError("EVENT_CHANGED", "Event access changed. Refresh and try again.");
    return details({ ...event, ...update }, member.role, true);
  });
}
