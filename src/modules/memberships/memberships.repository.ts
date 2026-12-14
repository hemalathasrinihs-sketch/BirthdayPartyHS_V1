import { ObjectId, type ClientSession, type Db, type Filter } from "mongodb";
import { z } from "zod";
import { normalizedMembershipEmailSchema } from "@/modules/memberships/memberships.schemas";

export type EventMemberRole = "OWNER" | "CO_ORGANIZER";
export type EventMemberStatus = "ACTIVE" | "PENDING" | "REMOVED";

export type EventMemberDocument = {
  _id: ObjectId;
  eventId: ObjectId;
  userId?: ObjectId | null;
  email: string;
  role: EventMemberRole;
  status: EventMemberStatus;
  invitedAt?: Date | null;
  joinedAt?: Date | null;
  removedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ActiveEventMembershipDocument = {
  _id: ObjectId;
  userId: ObjectId;
  eventId: ObjectId;
  role: EventMemberRole;
  createdAt: Date;
  updatedAt: Date;
};

const objectIdSchema = z.instanceof(ObjectId);
const normalizedEmailSchema = normalizedMembershipEmailSchema;

function assertMember(document: Omit<EventMemberDocument, "_id">): void {
  objectIdSchema.parse(document.eventId);
  if (document.userId != null) objectIdSchema.parse(document.userId);
  normalizedEmailSchema.parse(document.email);
  if (document.role !== "OWNER" && document.role !== "CO_ORGANIZER") {
    throw new Error("Invalid event member role.");
  }
  if (!(["ACTIVE", "PENDING", "REMOVED"] as string[]).includes(document.status)) {
    throw new Error("Invalid event member status.");
  }
  if (document.status === "ACTIVE" && document.userId == null) {
    throw new Error("Active memberships must be linked to a user.");
  }
  if (document.role === "OWNER" && document.status !== "ACTIVE") {
    throw new Error("Owner memberships must be active and linked to a user.");
  }
}

export async function insertEventMember(
  database: Db,
  input: Omit<EventMemberDocument, "_id"> & { _id?: ObjectId },
  session?: ClientSession,
): Promise<EventMemberDocument> {
  const { _id, ...fields } = input;
  fields.email = normalizedEmailSchema.parse(fields.email);
  assertMember(fields);
  const document: EventMemberDocument = { ...fields, _id: _id ?? new ObjectId() };
  await database
    .collection<EventMemberDocument>("eventMembers")
    .insertOne(document, session ? { session } : {});
  return document;
}

export async function findEventMemberById(
  database: Db,
  memberId: ObjectId,
  session?: ClientSession,
): Promise<EventMemberDocument | null> {
  objectIdSchema.parse(memberId);
  return database
    .collection<EventMemberDocument>("eventMembers")
    .findOne({ _id: memberId }, session ? { session } : {});
}

export async function findEventMemberByEventAndUser(
  database: Db,
  eventId: ObjectId,
  userId: ObjectId,
  session?: ClientSession,
): Promise<EventMemberDocument | null> {
  objectIdSchema.parse(eventId);
  objectIdSchema.parse(userId);
  return database
    .collection<EventMemberDocument>("eventMembers")
    .findOne({ eventId, userId }, session ? { session } : {});
}

export async function findEventMembersByEventAndEmail(
  database: Db,
  eventId: ObjectId,
  email: string,
  session?: ClientSession,
): Promise<EventMemberDocument[]> {
  objectIdSchema.parse(eventId);
  const normalizedEmail = normalizedEmailSchema.parse(email);
  return database
    .collection<EventMemberDocument>("eventMembers")
    .find({ eventId, email: normalizedEmail }, session ? { session } : {})
    .limit(2)
    .toArray();
}

export async function findEventMembersByEvent(
  database: Db,
  eventId: ObjectId,
  session?: ClientSession,
): Promise<EventMemberDocument[]> {
  objectIdSchema.parse(eventId);
  return database
    .collection<EventMemberDocument>("eventMembers")
    .find({ eventId }, session ? { session } : {})
    .toArray();
}

export async function findActiveEventMembersByUser(
  database: Db,
  userId: ObjectId,
): Promise<EventMemberDocument[]> {
  objectIdSchema.parse(userId);
  return database
    .collection<EventMemberDocument>("eventMembers")
    .find({ userId, status: "ACTIVE" })
    .toArray();
}

export async function findActiveEventMembersByEvents(
  database: Db,
  eventIds: ObjectId[],
): Promise<EventMemberDocument[]> {
  eventIds.forEach((eventId) => objectIdSchema.parse(eventId));
  if (eventIds.length === 0) return [];
  return database
    .collection<EventMemberDocument>("eventMembers")
    .find({ eventId: { $in: eventIds }, status: "ACTIVE" })
    .toArray();
}

export async function updateEventMember(
  database: Db,
  memberId: ObjectId,
  update: Partial<
    Pick<
      EventMemberDocument,
      "userId" | "email" | "role" | "status" | "invitedAt" | "joinedAt" | "removedAt"
    >
  >,
  session?: ClientSession,
  now = new Date(),
): Promise<boolean> {
  objectIdSchema.parse(memberId);
  if (Object.keys(update).length === 0)
    throw new Error("At least one membership field is required.");
  const normalizedEmail =
    update.email !== undefined ? normalizedEmailSchema.parse(update.email) : undefined;
  if (update.role !== undefined && update.role !== "OWNER" && update.role !== "CO_ORGANIZER") {
    throw new Error("Invalid event member role.");
  }
  if (
    update.status !== undefined &&
    !(["ACTIVE", "PENDING", "REMOVED"] as string[]).includes(update.status)
  ) {
    throw new Error("Invalid event member status.");
  }
  if (update.userId !== undefined && update.userId !== null) objectIdSchema.parse(update.userId);
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid membership update timestamp.");

  const collection = database.collection<EventMemberDocument>("eventMembers");
  const existing = await collection.findOne({ _id: memberId }, session ? { session } : {});
  if (!existing) return false;

  const normalizedUpdate = {
    ...update,
    ...(normalizedEmail !== undefined ? { email: normalizedEmail } : {}),
  };
  const nextMember: Omit<EventMemberDocument, "_id"> = {
    eventId: existing.eventId,
    userId: update.userId !== undefined ? update.userId : existing.userId,
    email: normalizedEmail ?? existing.email,
    role: update.role ?? existing.role,
    status: update.status ?? existing.status,
    invitedAt: update.invitedAt !== undefined ? update.invitedAt : existing.invitedAt,
    joinedAt: update.joinedAt !== undefined ? update.joinedAt : existing.joinedAt,
    removedAt: update.removedAt !== undefined ? update.removedAt : existing.removedAt,
    createdAt: existing.createdAt,
    updatedAt: now,
  };
  assertMember(nextMember);

  const userIdCondition =
    existing.userId === undefined ? { userId: { $exists: false } } : { userId: existing.userId };
  const filter: Filter<EventMemberDocument> = {
    _id: memberId,
    role: existing.role,
    status: existing.status,
    ...userIdCondition,
  };
  const result = await collection.updateOne(
    filter,
    { $set: { ...normalizedUpdate, updatedAt: now } },
    session ? { session } : {},
  );
  return result.matchedCount === 1;
}

export async function insertActiveEventMembership(
  database: Db,
  input: Omit<ActiveEventMembershipDocument, "_id" | "createdAt" | "updatedAt"> & {
    createdAt?: Date;
    updatedAt?: Date;
  },
  session?: ClientSession,
): Promise<ActiveEventMembershipDocument> {
  objectIdSchema.parse(input.userId);
  objectIdSchema.parse(input.eventId);
  if (input.role !== "OWNER" && input.role !== "CO_ORGANIZER") {
    throw new Error("Invalid active event membership role.");
  }
  const createdAt = input.createdAt ?? new Date();
  const updatedAt = input.updatedAt ?? createdAt;
  if (!Number.isFinite(createdAt.getTime()) || !Number.isFinite(updatedAt.getTime())) {
    throw new Error("Invalid active membership timestamp.");
  }
  const document: ActiveEventMembershipDocument = {
    ...input,
    _id: new ObjectId(),
    createdAt,
    updatedAt,
  };
  await database
    .collection<ActiveEventMembershipDocument>("activeEventMemberships")
    .insertOne(document, session ? { session } : {});
  return document;
}

export async function findActiveEventMembershipByUser(
  database: Db,
  userId: ObjectId,
  session?: ClientSession,
): Promise<ActiveEventMembershipDocument | null> {
  objectIdSchema.parse(userId);
  return database
    .collection<ActiveEventMembershipDocument>("activeEventMemberships")
    .findOne({ userId }, session ? { session } : {});
}

export async function findActiveEventMembershipsByUser(
  database: Db,
  userId: ObjectId,
  session?: ClientSession,
): Promise<ActiveEventMembershipDocument[]> {
  objectIdSchema.parse(userId);
  return database
    .collection<ActiveEventMembershipDocument>("activeEventMemberships")
    .find({ userId }, session ? { session } : {})
    .limit(2)
    .toArray();
}

export async function findActiveEventMembershipsByEvent(
  database: Db,
  eventId: ObjectId,
  session?: ClientSession,
): Promise<ActiveEventMembershipDocument[]> {
  objectIdSchema.parse(eventId);
  return database
    .collection<ActiveEventMembershipDocument>("activeEventMemberships")
    .find({ eventId }, session ? { session } : {})
    .toArray();
}

export async function deleteActiveEventMembershipByUser(
  database: Db,
  userId: ObjectId,
  session?: ClientSession,
): Promise<boolean> {
  objectIdSchema.parse(userId);
  const result = await database
    .collection<ActiveEventMembershipDocument>("activeEventMemberships")
    .deleteOne({ userId }, session ? { session } : {});
  return result.deletedCount === 1;
}

export async function deleteActiveEventMembershipByUserAndEvent(
  database: Db,
  userId: ObjectId,
  eventId: ObjectId,
  role: EventMemberRole,
  session?: ClientSession,
): Promise<boolean> {
  objectIdSchema.parse(userId);
  objectIdSchema.parse(eventId);
  if (role !== "OWNER" && role !== "CO_ORGANIZER")
    throw new Error("Invalid active event membership role.");
  const result = await database
    .collection<ActiveEventMembershipDocument>("activeEventMemberships")
    .deleteOne({ userId, eventId, role }, session ? { session } : {});
  return result.deletedCount === 1;
}

export async function deleteActiveEventMembershipsByEvent(
  database: Db,
  eventId: ObjectId,
  session?: ClientSession,
): Promise<number> {
  objectIdSchema.parse(eventId);
  const result = await database
    .collection<ActiveEventMembershipDocument>("activeEventMemberships")
    .deleteMany({ eventId }, session ? { session } : {});
  return result.deletedCount;
}
