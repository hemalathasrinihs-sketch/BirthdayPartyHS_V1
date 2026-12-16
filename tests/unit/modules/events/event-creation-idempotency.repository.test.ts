import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import {
  findEventCreationIdempotencyRecord,
  hashCanonicalEventCreationRequest,
  hashEventCreationIdempotencyKey,
  insertEventCreationIdempotencyRecord,
} from "@/modules/events/event-creation-idempotency.repository";

const ownerId = new ObjectId();
const eventId = new ObjectId();
const rawKey = "4bcb409a-81b5-47a7-9ae8-6f9ac9b65708";
const canonicalRequest = '{"childName":"Aarav","theme":"superhero"}';
const snapshot = {
  event: {
    id: eventId.toHexString(),
    childName: "Aarav",
    eventDate: "2027-02-14",
    timezone: "Asia/Kolkata",
    theme: "superhero",
    status: "ACTIVE" as const,
  },
};

function createDatabase() {
  const insertOne = vi.fn(async () => ({ acknowledged: true }));
  const findOne = vi.fn(async () => null);
  const collection = vi.fn(() => ({ insertOne, findOne }));
  return { database: { collection } as unknown as Db, insertOne, findOne };
}

describe("event creation idempotency repository", () => {
  it("hashes raw keys and canonical requests with SHA-256", () => {
    expect(hashEventCreationIdempotencyKey(rawKey)).toBe(
      createHash("sha256").update(rawKey).digest("hex"),
    );
    expect(hashCanonicalEventCreationRequest(canonicalRequest)).toBe(
      createHash("sha256").update(canonicalRequest).digest("hex"),
    );
    expect(hashEventCreationIdempotencyKey(rawKey)).not.toBe(rawKey);
  });

  it("stores only the hashed key and strict sanitized snapshot, with session propagation", async () => {
    const { database, insertOne } = createDatabase();
    const session = {} as never;
    const createdAt = new Date("2026-12-10T00:00:00.000Z");
    const expiresAt = new Date("2026-12-11T00:00:00.000Z");

    const record = await insertEventCreationIdempotencyRecord(
      database,
      {
        ownerId,
        rawKey,
        canonicalRequest,
        eventId,
        responseSnapshot: snapshot,
        createdAt,
        expiresAt,
      },
      session,
    );

    expect(record.keyHash).toBe(hashEventCreationIdempotencyKey(rawKey));
    expect(record.requestHash).toBe(hashCanonicalEventCreationRequest(canonicalRequest));
    expect(record).not.toHaveProperty("rawKey");
    expect(record.responseSnapshot).toEqual(snapshot);
    expect(record.responseSnapshot).not.toHaveProperty("invitationUrl");
    expect(record.responseSnapshot).not.toHaveProperty("galleryUrl");
    expect(insertOne).toHaveBeenCalledWith(record, { session });
  });

  it("rejects raw token links in a response snapshot and expired timestamps", async () => {
    const { database, insertOne } = createDatabase();
    const createdAt = new Date("2026-12-10T00:00:00.000Z");

    await expect(
      insertEventCreationIdempotencyRecord(database, {
        ownerId,
        rawKey,
        canonicalRequest,
        eventId,
        responseSnapshot: {
          ...snapshot,
          invitationUrl: "https://example.test/invite/raw",
        } as never,
        createdAt,
        expiresAt: new Date("2026-12-11T00:00:00.000Z"),
      }),
    ).rejects.toThrow();
    await expect(
      insertEventCreationIdempotencyRecord(database, {
        ownerId,
        rawKey,
        canonicalRequest,
        eventId,
        responseSnapshot: snapshot,
        createdAt,
        expiresAt: createdAt,
      }),
    ).rejects.toThrow("Idempotency expiration must be later than creation.");
    expect(insertOne).not.toHaveBeenCalled();
  });

  it("rejects response snapshots whose event ID differs from the record event ID", async () => {
    const { database, insertOne } = createDatabase();

    await expect(
      insertEventCreationIdempotencyRecord(database, {
        ownerId,
        rawKey,
        canonicalRequest,
        eventId,
        responseSnapshot: {
          ...snapshot,
          event: { ...snapshot.event, id: new ObjectId().toHexString() },
        },
        expiresAt: new Date(Date.now() + 60_000),
      }),
    ).rejects.toThrow("Idempotency response snapshot event ID must match the record event ID.");
    expect(insertOne).not.toHaveBeenCalled();
  });

  it("looks up by owner and key hash without filtering TTL expiry", async () => {
    const { database, findOne } = createDatabase();
    const session = {} as never;

    await expect(
      findEventCreationIdempotencyRecord(database, ownerId, rawKey, session),
    ).resolves.toBeNull();
    expect(findOne).toHaveBeenCalledWith(
      { ownerId, keyHash: hashEventCreationIdempotencyKey(rawKey) },
      { session },
    );
  });
});
