import { createHash } from "node:crypto";
import { ObjectId, type ClientSession, type Db } from "mongodb";
import {
  eventCreationResponseSnapshotSchema,
  idempotencyKeySchema,
} from "@/modules/events/events.schemas";
import type {
  EventCreationIdempotencyDocument,
  EventCreationResponseSnapshot,
} from "@/modules/events/events.types";

export const EVENT_CREATION_IDEMPOTENCY_RETENTION_MS = 24 * 60 * 60 * 1000;

export function hashEventCreationIdempotencyKey(rawKey: string): string {
  const key = idempotencyKeySchema.parse(rawKey);
  return createHash("sha256").update(key, "utf8").digest("hex");
}

/** Hashes an already-canonical request serialization; canonicalization stays with the caller. */
export function hashCanonicalEventCreationRequest(canonicalRequest: string): string {
  if (!canonicalRequest.trim()) throw new Error("Canonical event request is required.");
  return createHash("sha256").update(canonicalRequest, "utf8").digest("hex");
}

export type NewEventCreationIdempotencyRecord = {
  ownerId: ObjectId;
  rawKey: string;
  canonicalRequest: string;
  eventId: ObjectId;
  responseSnapshot: EventCreationResponseSnapshot;
  createdAt?: Date;
  expiresAt: Date;
};

export async function insertEventCreationIdempotencyRecord(
  database: Db,
  input: NewEventCreationIdempotencyRecord,
  session?: ClientSession,
): Promise<EventCreationIdempotencyDocument> {
  if (!(input.ownerId instanceof ObjectId) || !(input.eventId instanceof ObjectId)) {
    throw new Error("Idempotency owner and event IDs must be MongoDB ObjectIds.");
  }
  const createdAt = input.createdAt ?? new Date();
  if (!Number.isFinite(createdAt.getTime()) || !Number.isFinite(input.expiresAt.getTime())) {
    throw new Error("Invalid idempotency record timestamp.");
  }
  if (input.expiresAt.getTime() <= createdAt.getTime()) {
    throw new Error("Idempotency expiration must be later than creation.");
  }

  const responseSnapshot = eventCreationResponseSnapshotSchema.parse(
    input.responseSnapshot,
  ) as EventCreationResponseSnapshot;
  if (responseSnapshot.event.id.toLowerCase() !== input.eventId.toHexString()) {
    throw new Error("Idempotency response snapshot event ID must match the record event ID.");
  }
  const document: EventCreationIdempotencyDocument = {
    _id: new ObjectId(),
    ownerId: input.ownerId,
    keyHash: hashEventCreationIdempotencyKey(input.rawKey),
    requestHash: hashCanonicalEventCreationRequest(input.canonicalRequest),
    eventId: input.eventId,
    responseSnapshot,
    createdAt,
    expiresAt: input.expiresAt,
  };

  await database
    .collection<EventCreationIdempotencyDocument>("eventCreationIdempotency")
    .insertOne(document, session ? { session } : {});
  return document;
}

export async function findEventCreationIdempotencyRecord(
  database: Db,
  ownerId: ObjectId,
  rawKey: string,
  session?: ClientSession,
): Promise<EventCreationIdempotencyDocument | null> {
  if (!(ownerId instanceof ObjectId))
    throw new Error("Idempotency owner ID must be a MongoDB ObjectId.");
  const keyHash = hashEventCreationIdempotencyKey(rawKey);
  return database
    .collection<EventCreationIdempotencyDocument>("eventCreationIdempotency")
    .findOne({ ownerId, keyHash }, session ? { session } : {});
}

export async function deleteExpiredEventCreationIdempotencyRecord(
  database: Db,
  ownerId: ObjectId,
  rawKey: string,
  now: Date,
  session?: ClientSession,
): Promise<boolean> {
  if (!(ownerId instanceof ObjectId))
    throw new Error("Idempotency owner ID must be a MongoDB ObjectId.");
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid idempotency timestamp.");
  const result = await database
    .collection<EventCreationIdempotencyDocument>("eventCreationIdempotency")
    .deleteOne(
      { ownerId, keyHash: hashEventCreationIdempotencyKey(rawKey), expiresAt: { $lte: now } },
      session ? { session } : {},
    );
  return result.deletedCount === 1;
}
