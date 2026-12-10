import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import {
  deleteActiveEventMembershipByUser,
  findActiveEventMembershipByUser,
  findEventMemberByEventAndUser,
  insertActiveEventMembership,
  insertEventMember,
  type EventMemberDocument,
  updateEventMember,
} from "@/modules/memberships/memberships.repository";

const eventId = new ObjectId();
const userId = new ObjectId();
const memberId = new ObjectId();

function createDatabase(existingMember: EventMemberDocument | null = null) {
  const insertOne = vi.fn(async () => ({ acknowledged: true, insertedId: memberId }));
  const findOne = vi.fn(async () => existingMember);
  const updateOne = vi.fn(async () => ({ matchedCount: 1, modifiedCount: 1 }));
  const deleteOne = vi.fn(async () => ({ deletedCount: 1 }));
  const collection = vi.fn(() => ({ insertOne, findOne, updateOne, deleteOne }));
  return {
    database: { collection } as unknown as Db,
    collection,
    insertOne,
    findOne,
    updateOne,
    deleteOne,
  };
}

describe("membership repositories", () => {
  it("inserts normalized membership records, including preserved removed members", async () => {
    const { database, insertOne } = createDatabase();
    const now = new Date("2026-12-10T00:00:00.000Z");
    const removed = await insertEventMember(database, {
      eventId,
      userId,
      email: "  ORGANIZER@example.com ",
      role: "CO_ORGANIZER",
      status: "REMOVED",
      invitedAt: new Date("2026-12-01T00:00:00.000Z"),
      joinedAt: new Date("2026-12-02T00:00:00.000Z"),
      removedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    expect(removed._id).toBeInstanceOf(ObjectId);
    expect(removed.status).toBe("REMOVED");
    expect(removed.email).toBe("organizer@example.com");
    expect(insertOne).toHaveBeenCalledWith(removed, {});
  });

  it("supports reactivation by updating the same removed membership record", async () => {
    const removedMember: EventMemberDocument = {
      _id: memberId,
      eventId,
      userId,
      email: "organizer@example.com",
      role: "CO_ORGANIZER",
      status: "REMOVED",
      removedAt: new Date("2026-12-09T00:00:00.000Z"),
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-09T00:00:00.000Z"),
    };
    const { database, updateOne } = createDatabase(removedMember);
    const now = new Date("2026-12-10T00:00:00.000Z");

    await expect(
      updateEventMember(
        database,
        memberId,
        { status: "ACTIVE", userId, joinedAt: now, removedAt: null },
        undefined,
        now,
      ),
    ).resolves.toBe(true);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: memberId, role: "CO_ORGANIZER", status: "REMOVED", userId },
      {
        $set: { status: "ACTIVE", userId, joinedAt: now, removedAt: null, updatedAt: now },
      },
      {},
    );
  });

  it("requires a user ID for active insertions and active updates", async () => {
    const pendingMember: EventMemberDocument = {
      _id: memberId,
      eventId,
      userId: null,
      email: "pending@example.com",
      role: "CO_ORGANIZER",
      status: "PENDING",
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    };
    const { database, collection, insertOne, updateOne } = createDatabase(pendingMember);

    await expect(
      insertEventMember(database, {
        eventId,
        userId: null,
        email: "active@example.com",
        role: "CO_ORGANIZER",
        status: "ACTIVE",
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    ).rejects.toThrow("Active memberships must be linked to a user.");
    await expect(updateEventMember(database, memberId, { status: "ACTIVE" })).rejects.toThrow(
      "Active memberships must be linked to a user.",
    );
    await expect(
      updateEventMember(database, memberId, { status: "ACTIVE", userId: null }),
    ).rejects.toThrow("Active memberships must be linked to a user.");
    expect(collection).toHaveBeenCalledTimes(2);
    expect(insertOne).not.toHaveBeenCalled();
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("allows pending co-organizer memberships without a user ID", async () => {
    const { database, insertOne } = createDatabase();
    const pending = await insertEventMember(database, {
      eventId,
      userId: null,
      email: "  INVITED@example.com ",
      role: "CO_ORGANIZER",
      status: "PENDING",
      invitedAt: new Date("2026-12-10T00:00:00.000Z"),
      createdAt: new Date("2026-12-10T00:00:00.000Z"),
      updatedAt: new Date("2026-12-10T00:00:00.000Z"),
    });

    expect(pending.userId).toBeNull();
    expect(pending.status).toBe("PENDING");
    expect(pending.email).toBe("invited@example.com");
    expect(insertOne).toHaveBeenCalledWith(pending, {});
  });

  it("queries linked membership by ObjectIds and propagates sessions", async () => {
    const { database, findOne } = createDatabase();
    const session = {} as never;

    await expect(
      findEventMemberByEventAndUser(database, eventId, userId, session),
    ).resolves.toBeNull();
    expect(findOne).toHaveBeenCalledWith({ eventId, userId }, { session });
  });

  it("persists and looks up active membership locks by user ID", async () => {
    const { database, collection, insertOne, findOne, deleteOne } = createDatabase();
    const now = new Date("2026-12-10T00:00:00.000Z");
    const session = {} as never;
    const lock = await insertActiveEventMembership(
      database,
      { userId, eventId, role: "OWNER", createdAt: now },
      session,
    );

    expect(lock._id).toBeInstanceOf(ObjectId);
    expect(lock.createdAt).toBe(now);
    await expect(findActiveEventMembershipByUser(database, userId, session)).resolves.toBeNull();
    await expect(deleteActiveEventMembershipByUser(database, userId, session)).resolves.toBe(true);
    expect(collection).toHaveBeenCalledWith("activeEventMemberships");
    expect(insertOne).toHaveBeenCalledWith(lock, { session });
    expect(findOne).toHaveBeenCalledWith({ userId }, { session });
    expect(deleteOne).toHaveBeenCalledWith({ userId }, { session });
  });

  it("rejects malformed role/status and empty updates before database access", async () => {
    const { database, collection } = createDatabase();

    await expect(
      insertEventMember(database, {
        eventId,
        userId,
        email: "owner@example.com",
        role: "OWNER",
        status: "PENDING",
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    ).rejects.toThrow("Owner memberships must be active and linked to a user.");
    await expect(updateEventMember(database, memberId, {})).rejects.toThrow(
      "At least one membership field is required.",
    );
    expect(collection).not.toHaveBeenCalled();
  });
});
