import { ObjectId, type ClientSession, type Db } from "mongodb";
import { eventIdSchema } from "@/modules/events/events.schemas";
import { getEventArchiveAt, isDateOnlyString, isIanaTimeZone } from "@/server/time/event-lifecycle";
import type {
  EventDocument,
  EventStatus,
  GalleryTokenDocument,
  InvitationTokenDocument,
} from "@/modules/events/events.types";

const EVENT_TOKEN_HASH_PATTERN = /^[a-f\d]{64}$/i;
const KEY_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

type EventUpdate = Partial<
  Pick<
    EventDocument,
    | "childName"
    | "eventDate"
    | "timezone"
    | "theme"
    | "venue"
    | "status"
    | "invitationTokens"
    | "galleryTokens"
    | "archiveAt"
    | "archivedAt"
    | "deletedAt"
    | "purgeAt"
  >
>;

export type NewEventDocument = Omit<EventDocument, "_id" | "createdAt" | "updatedAt"> & {
  _id?: ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
};

function assertObjectIdString(value: string): void {
  eventIdSchema.parse(value);
}

function assertTokenFields(token: {
  hash: string;
  keyVersion: string;
  tokenVersion: number;
}): void {
  if (!EVENT_TOKEN_HASH_PATTERN.test(token.hash)) throw new Error("Invalid event token hash.");
  if (!KEY_VERSION_PATTERN.test(token.keyVersion))
    throw new Error("Invalid event token key version.");
  if (!Number.isSafeInteger(token.tokenVersion) || token.tokenVersion < 1) {
    throw new Error("Invalid event token version.");
  }
}

function assertExactTokenFields(token: object, allowedFields: readonly string[]): void {
  if (Object.keys(token).some((field) => !allowedFields.includes(field))) {
    throw new Error("Event token metadata contains unsupported fields.");
  }
}

export function assertInvitationTokenSet(tokens: readonly InvitationTokenDocument[]): void {
  let currentCount = 0;
  let previousCount = 0;
  const hashes: string[] = [];
  for (const token of tokens) {
    assertExactTokenFields(token, ["hash", "keyVersion", "tokenVersion", "status", "validUntil"]);
    assertTokenFields(token);
    hashes.push(token.hash);
    if (token.status === "CURRENT") {
      currentCount += 1;
      if (token.validUntil != null) throw new Error("Current invitation tokens cannot expire.");
    } else if (token.status === "PREVIOUS") {
      previousCount += 1;
      if (!(token.validUntil instanceof Date) || !Number.isFinite(token.validUntil.getTime())) {
        throw new Error("Previous invitation tokens require a valid expiration time.");
      }
    } else {
      throw new Error("Invalid invitation token status.");
    }
  }
  if (currentCount !== 1)
    throw new Error("An event must have exactly one current invitation token.");
  if (previousCount > 1)
    throw new Error("An event can have at most one previous invitation token.");
  if (new Set(hashes).size !== hashes.length) {
    throw new Error("Invitation token hashes must be unique within an event.");
  }
}

export function assertGalleryTokenSet(tokens: readonly GalleryTokenDocument[]): void {
  if (tokens.length > 1) throw new Error("An event can have only one current gallery token.");
  for (const token of tokens) {
    assertExactTokenFields(token, ["hash", "keyVersion", "tokenVersion"]);
    assertTokenFields(token);
  }
}

function assertEventDocument(document: NewEventDocument): void {
  if (document._id !== undefined && !(document._id instanceof ObjectId)) {
    throw new Error("Event ID must be a MongoDB ObjectId.");
  }
  if (!(document.ownerId instanceof ObjectId)) throw new Error("An event owner ID is required.");
  if (!document.childName.trim()) throw new Error("An event child name is required.");
  if (!isDateOnlyString(document.eventDate)) throw new Error("Invalid event date.");
  if (!isIanaTimeZone(document.timezone)) throw new Error("Invalid event timezone.");
  if (!document.theme.trim()) throw new Error("An event theme is required.");
  for (const timestamp of [
    document.createdAt,
    document.updatedAt,
    document.archiveAt,
    document.archivedAt,
    document.deletedAt,
    document.purgeAt,
  ]) {
    if (
      timestamp != null &&
      (!(timestamp instanceof Date) || !Number.isFinite(timestamp.getTime()))
    ) {
      throw new Error("Invalid event lifecycle timestamp.");
    }
  }
  if (!["ACTIVE", "ARCHIVED", "DELETED"].includes(document.status)) {
    throw new Error("Invalid event status.");
  }
  assertInvitationTokenSet(document.invitationTokens);
  assertGalleryTokenSet(document.galleryTokens);
}

function assertEventUpdate(update: EventUpdate): void {
  if (Object.keys(update).length === 0) throw new Error("At least one event field is required.");
  if (update.childName !== undefined && !update.childName.trim()) {
    throw new Error("An event child name is required.");
  }
  if (update.eventDate !== undefined && !isDateOnlyString(update.eventDate)) {
    throw new Error("Invalid event date.");
  }
  if (update.timezone !== undefined && !isIanaTimeZone(update.timezone)) {
    throw new Error("Invalid event timezone.");
  }
  if (update.theme !== undefined && !update.theme.trim())
    throw new Error("An event theme is required.");
  for (const timestamp of [update.archiveAt, update.archivedAt, update.deletedAt, update.purgeAt]) {
    if (
      timestamp != null &&
      (!(timestamp instanceof Date) || !Number.isFinite(timestamp.getTime()))
    ) {
      throw new Error("Invalid event lifecycle timestamp.");
    }
  }
  if (update.status !== undefined && !["ACTIVE", "ARCHIVED", "DELETED"].includes(update.status)) {
    throw new Error("Invalid event status.");
  }
  if (update.invitationTokens !== undefined) assertInvitationTokenSet(update.invitationTokens);
  if (update.galleryTokens !== undefined) assertGalleryTokenSet(update.galleryTokens);
}

export async function insertEvent(
  database: Db,
  input: NewEventDocument,
  session?: ClientSession,
): Promise<EventDocument> {
  assertEventDocument(input);
  const now = input.createdAt ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid event creation timestamp.");
  const document: EventDocument = {
    ...input,
    archiveAt: input.archiveAt ?? getEventArchiveAt(input.eventDate, input.timezone),
    _id: input._id ?? new ObjectId(),
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
  };
  await database
    .collection<EventDocument>("events")
    .insertOne(document, session ? { session } : {});
  return document;
}

export async function findEventById(
  database: Db,
  eventId: string,
  session?: ClientSession,
): Promise<EventDocument | null> {
  assertObjectIdString(eventId);
  const options = session ? { session } : {};
  return database
    .collection<EventDocument>("events")
    .findOne({ _id: new ObjectId(eventId) }, options);
}

export async function findEventByIdAndOwner(
  database: Db,
  eventId: string,
  ownerId: ObjectId,
  session?: ClientSession,
): Promise<EventDocument | null> {
  assertObjectIdString(eventId);
  return database
    .collection<EventDocument>("events")
    .findOne({ _id: new ObjectId(eventId), ownerId }, session ? { session } : {});
}

export async function findEventsByOwner(
  database: Db,
  ownerId: ObjectId,
  options: { status?: EventStatus; session?: ClientSession } = {},
): Promise<EventDocument[]> {
  const cursor = database
    .collection<EventDocument>("events")
    .find(
      options.status ? { ownerId, status: options.status } : { ownerId },
      options.session ? { session: options.session } : {},
    );
  return cursor.toArray();
}

export async function findEventsByIds(
  database: Db,
  eventIds: ObjectId[],
): Promise<EventDocument[]> {
  eventIds.forEach((eventId) => {
    if (!(eventId instanceof ObjectId)) throw new Error("Invalid event ID.");
  });
  if (eventIds.length === 0) return [];
  return database
    .collection<EventDocument>("events")
    .find({ _id: { $in: eventIds } })
    .toArray();
}

export async function findEventsDueForArchive(
  database: Db,
  now: Date,
  limit = 100,
): Promise<EventDocument[]> {
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid archive scan timestamp.");
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new Error("Invalid archive scan batch size.");
  return database
    .collection<EventDocument>("events")
    .find({ status: "ACTIVE", archiveAt: { $type: "date", $lte: now } })
    .sort({ archiveAt: 1, _id: 1 })
    .limit(limit)
    .toArray();
}

export async function updateEventIfStatus(
  database: Db,
  eventId: string,
  expectedStatus: EventStatus,
  update: EventUpdate,
  session?: ClientSession,
  now = new Date(),
): Promise<boolean> {
  assertObjectIdString(eventId);
  if (!(["ACTIVE", "ARCHIVED", "DELETED"] as string[]).includes(expectedStatus))
    throw new Error("Invalid expected event status.");
  assertEventUpdate(update);
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid event update timestamp.");
  const existing = await database
    .collection<EventDocument>("events")
    .findOne({ _id: new ObjectId(eventId), status: expectedStatus }, session ? { session } : {});
  if (!existing) return false;
  const normalizedUpdate =
    update.archiveAt === undefined &&
    (update.eventDate !== undefined || update.timezone !== undefined) &&
    existing.status === "ACTIVE"
      ? {
          ...update,
          archiveAt: getEventArchiveAt(
            update.eventDate ?? existing.eventDate,
            update.timezone ?? existing.timezone,
          ),
        }
      : update;
  assertEventUpdate(normalizedUpdate);
  const result = await database
    .collection<EventDocument>("events")
    .updateOne(
      { _id: new ObjectId(eventId), status: expectedStatus },
      { $set: { ...normalizedUpdate, updatedAt: now } },
      session ? { session } : {},
    );
  return result.matchedCount === 1;
}

export async function updateEvent(
  database: Db,
  eventId: string,
  update: EventUpdate,
  session?: ClientSession,
  now = new Date(),
): Promise<boolean> {
  assertObjectIdString(eventId);
  assertEventUpdate(update);
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid event update timestamp.");
  const existing = await database
    .collection<EventDocument>("events")
    .findOne({ _id: new ObjectId(eventId) }, session ? { session } : {});
  if (!existing) return false;
  const normalizedUpdate =
    update.archiveAt === undefined &&
    (update.eventDate !== undefined || update.timezone !== undefined) &&
    existing.status === "ACTIVE"
      ? {
          ...update,
          archiveAt: getEventArchiveAt(
            update.eventDate ?? existing.eventDate,
            update.timezone ?? existing.timezone,
          ),
        }
      : update;
  assertEventUpdate(normalizedUpdate);
  const result = await database
    .collection<EventDocument>("events")
    .updateOne(
      { _id: new ObjectId(eventId) },
      { $set: { ...normalizedUpdate, updatedAt: now } },
      session ? { session } : {},
    );
  return result.matchedCount === 1;
}
