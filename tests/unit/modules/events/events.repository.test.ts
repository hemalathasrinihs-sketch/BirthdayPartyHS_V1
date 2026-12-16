import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import {
  findEventById,
  findEventByIdAndOwner,
  insertEvent,
  updateEvent,
} from "@/modules/events/events.repository";
import type { EventDocument, InvitationTokenDocument } from "@/modules/events/events.types";

const ownerId = new ObjectId();
const eventId = new ObjectId();
const currentInvitation: InvitationTokenDocument = {
  hash: "a".repeat(64),
  keyVersion: "v1",
  tokenVersion: 1,
  status: "CURRENT",
};

function createDatabase() {
  const insertOne = vi.fn(async () => ({ acknowledged: true, insertedId: eventId }));
  const findOne = vi.fn(async () => null as EventDocument | null);
  const updateOne = vi.fn(async () => ({ matchedCount: 1, modifiedCount: 1 }));
  const collection = vi.fn(() => ({ insertOne, findOne, updateOne }));
  return {
    database: { collection } as unknown as Db,
    collection,
    insertOne,
    findOne,
    updateOne,
  };
}

function createEventInput() {
  return {
    ownerId,
    childName: "Aarav",
    eventDate: "2027-02-14",
    timezone: "Asia/Kolkata",
    theme: "DINOSAUR",
    venue: { venueName: "Community Hall", directionsUrl: "https://maps.google.com/example" },
    status: "ACTIVE" as const,
    invitationTokens: [currentInvitation],
    galleryTokens: [{ hash: "b".repeat(64), keyVersion: "v1", tokenVersion: 1 }],
    archiveAt: new Date("2027-02-20T18:30:00.000Z"),
    archivedAt: null,
    deletedAt: null,
    purgeAt: null,
  };
}

describe("event repository", () => {
  it("stores mapped fields and timestamps with MongoDB ObjectIds and propagates sessions", async () => {
    const { database, insertOne } = createDatabase();
    const session = {} as never;
    const event = await insertEvent(database, createEventInput(), session);

    expect(event._id).toBeInstanceOf(ObjectId);
    expect(event.ownerId).toEqual(ownerId);
    expect(event.venue).toEqual({
      venueName: "Community Hall",
      directionsUrl: "https://maps.google.com/example",
    });
    expect(event.invitationTokens[0]).toEqual(currentInvitation);
    expect(event.galleryTokens[0]?.hash).toBe("b".repeat(64));
    expect(event.createdAt).toBeInstanceOf(Date);
    expect(insertOne).toHaveBeenCalledWith(event, { session });
  });

  it("honors a preallocated MongoDB event ID for token creation and insertion", async () => {
    const { database, insertOne } = createDatabase();
    const requestedId = new ObjectId();
    const event = await insertEvent(database, { ...createEventInput(), _id: requestedId });

    expect(event._id).toEqual(requestedId);
    expect(insertOne).toHaveBeenCalledWith(event, {});
  });

  it("derives archiveAt from the seventh calendar day in the event timezone", async () => {
    const { database, insertOne } = createDatabase();
    const eventWithoutArchiveAt = { ...createEventInput(), archiveAt: null };
    const event = await insertEvent(database, eventWithoutArchiveAt);
    expect(event.archiveAt?.toISOString()).toBe("2027-02-20T18:30:00.000Z");
    expect(insertOne).toHaveBeenCalledWith(event, {});
  });

  it("requires exactly one current token and rejects multiple previous tokens or missing expiry", async () => {
    const { database, insertOne } = createDatabase();
    const previous: InvitationTokenDocument = {
      hash: "c".repeat(64),
      keyVersion: "v1",
      tokenVersion: 2,
      status: "PREVIOUS",
      validUntil: new Date("2027-02-15T00:00:00.000Z"),
    };

    await expect(
      insertEvent(database, {
        ...createEventInput(),
        invitationTokens: [currentInvitation, { ...currentInvitation, tokenVersion: 2 }],
      }),
    ).rejects.toThrow("An event must have exactly one current invitation token.");
    await expect(
      insertEvent(database, { ...createEventInput(), invitationTokens: [] }),
    ).rejects.toThrow("An event must have exactly one current invitation token.");
    await expect(
      insertEvent(database, {
        ...createEventInput(),
        invitationTokens: [currentInvitation, previous, { ...previous, tokenVersion: 3 }],
      }),
    ).rejects.toThrow("An event can have at most one previous invitation token.");
    await expect(
      insertEvent(database, {
        ...createEventInput(),
        invitationTokens: [currentInvitation, { ...previous, validUntil: null }],
      }),
    ).rejects.toThrow("Previous invitation tokens require a valid expiration time.");
    expect(insertOne).not.toHaveBeenCalled();
  });

  it("rejects more than one current gallery token and invalid date-only values", async () => {
    const { database, insertOne } = createDatabase();

    await expect(
      insertEvent(database, {
        ...createEventInput(),
        galleryTokens: [
          { hash: "b".repeat(64), keyVersion: "v1", tokenVersion: 1 },
          { hash: "c".repeat(64), keyVersion: "v1", tokenVersion: 2 },
        ],
      }),
    ).rejects.toThrow("An event can have only one current gallery token.");
    await expect(
      insertEvent(database, { ...createEventInput(), eventDate: "2027-02-29" }),
    ).rejects.toThrow("Invalid event date.");
    expect(insertOne).not.toHaveBeenCalled();
  });

  it("rejects raw tokens or unsupported security metadata from event persistence", async () => {
    const { database, insertOne } = createDatabase();

    await expect(
      insertEvent(database, {
        ...createEventInput(),
        invitationTokens: [
          { ...currentInvitation, token: "usable-raw-token" } as unknown as InvitationTokenDocument,
        ],
      }),
    ).rejects.toThrow("Event token metadata contains unsupported fields.");
    expect(insertOne).not.toHaveBeenCalled();
  });

  it("rejects duplicate hashes within the same event and malformed token hashes", async () => {
    const { database, insertOne } = createDatabase();
    const sameHashPrevious: InvitationTokenDocument = {
      ...currentInvitation,
      status: "PREVIOUS",
      validUntil: new Date("2027-02-15T00:00:00.000Z"),
    };

    await expect(
      insertEvent(database, {
        ...createEventInput(),
        invitationTokens: [currentInvitation, sameHashPrevious],
      }),
    ).rejects.toThrow("Invitation token hashes must be unique within an event.");
    await expect(
      insertEvent(database, {
        ...createEventInput(),
        invitationTokens: [{ ...currentInvitation, hash: "not-a-sha256-hash" }],
      }),
    ).rejects.toThrow("Invalid event token hash.");
    expect(insertOne).not.toHaveBeenCalled();
  });

  it("queries by ObjectId and owner, returns missing documents, and passes sessions", async () => {
    const { database, collection, findOne } = createDatabase();
    const session = {} as never;

    await expect(findEventById(database, eventId.toHexString(), session)).resolves.toBeNull();
    await expect(
      findEventByIdAndOwner(database, eventId.toHexString(), ownerId, session),
    ).resolves.toBeNull();

    expect(collection).toHaveBeenCalledWith("events");
    expect(findOne).toHaveBeenNthCalledWith(1, { _id: eventId }, { session });
    expect(findOne).toHaveBeenNthCalledWith(2, { _id: eventId, ownerId }, { session });
  });

  it("updates only supplied persistence fields and returns false for a missing record", async () => {
    const { database, updateOne, findOne } = createDatabase();
    const session = {} as never;
    const now = new Date("2026-12-10T00:00:00.000Z");
    findOne.mockResolvedValue({
      ...createEventInput(),
      _id: eventId,
      createdAt: now,
      updatedAt: now,
    } as EventDocument);

    await expect(
      updateEvent(database, eventId.toHexString(), { theme: "SPACE" }, session, now),
    ).resolves.toBe(true);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: eventId },
      { $set: { theme: "SPACE", updatedAt: now } },
      { session },
    );
    await expect(updateEvent(database, eventId.toHexString(), {})).rejects.toThrow(
      "At least one event field is required.",
    );
  });

  it("recalculates archiveAt when an active event date or timezone changes", async () => {
    const { database, updateOne, findOne } = createDatabase();
    const now = new Date("2026-12-10T00:00:00.000Z");
    findOne.mockResolvedValue({
      ...createEventInput(),
      _id: eventId,
      createdAt: now,
      updatedAt: now,
    } as EventDocument);
    await expect(
      updateEvent(database, eventId.toHexString(), { eventDate: "2027-01-15" }, undefined, now),
    ).resolves.toBe(true);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: eventId },
      {
        $set: {
          eventDate: "2027-01-15",
          archiveAt: new Date("2027-01-21T18:30:00.000Z"),
          updatedAt: now,
        },
      },
      {},
    );
  });
});
