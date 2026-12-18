import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  database: { collection: vi.fn() },
  session: {},
  findEventMemberByEventAndUser: vi.fn(),
  updateEventMember: vi.fn(),
  findEventById: vi.fn(),
  findEventByIdAndOwner: vi.fn(),
  findEventsDueForArchive: vi.fn(),
  updateEventIfStatus: vi.fn(),
  findActiveEventMembershipsByEvent: vi.fn(),
  findActiveEventMembershipsByUser: vi.fn(),
  findEventMembersByEvent: vi.fn(),
  insertActiveEventMembership: vi.fn(),
  deleteActiveEventMembershipsByEvent: vi.fn(),
  getOrganizerProfileByGoogleSubject: vi.fn(),
  generateEventToken: vi.fn(),
  getConfiguredEventTokenKeyring: vi.fn(),
  withMongoTransaction: vi.fn(),
  getDatabase: vi.fn(),
  getServerEnv: vi.fn(),
}));

vi.mock("@/modules/events/events.repository", () => ({
  findEventById: mocks.findEventById,
  findEventByIdAndOwner: mocks.findEventByIdAndOwner,
  findEventsDueForArchive: mocks.findEventsDueForArchive,
  updateEventIfStatus: mocks.updateEventIfStatus,
}));

vi.mock("@/modules/memberships/memberships.repository", () => ({
  deleteActiveEventMembershipsByEvent: mocks.deleteActiveEventMembershipsByEvent,
  findActiveEventMembershipsByEvent: mocks.findActiveEventMembershipsByEvent,
  findActiveEventMembershipsByUser: mocks.findActiveEventMembershipsByUser,
  findEventMemberByEventAndUser: mocks.findEventMemberByEventAndUser,
  updateEventMember: mocks.updateEventMember,
  findEventMembersByEvent: mocks.findEventMembersByEvent,
  insertActiveEventMembership: mocks.insertActiveEventMembership,
}));

vi.mock("@/modules/users/users.service", () => ({
  getOrganizerProfileByGoogleSubject: mocks.getOrganizerProfileByGoogleSubject,
}));

vi.mock("@/server/db/mongodb", () => ({
  getDatabase: mocks.getDatabase,
  withMongoTransaction: mocks.withMongoTransaction,
}));

vi.mock("@/server/security/event-tokens", () => ({
  generateEventToken: mocks.generateEventToken,
  getConfiguredEventTokenKeyring: mocks.getConfiguredEventTokenKeyring,
  hashEventToken: vi.fn(),
  verifyEventToken: vi.fn(),
}));

vi.mock("@/server/config/env", () => ({ getServerEnv: mocks.getServerEnv }));

import {
  getEventDetails,
  patchEvent,
  archiveEventIfDue,
  deleteEvent,
  restoreEvent,
  rotateInvitationLink,
} from "@/modules/events/events.service";
import type { EventDocument } from "@/modules/events/events.types";

const now = new Date("2027-01-20T00:00:00.000Z");
const ownerId = new ObjectId();
const coOrganizerId = new ObjectId();
const eventId = new ObjectId();
const ownerSubject = "google-owner-subject";

function eventFixture(status: EventDocument["status"] = "ACTIVE"): EventDocument {
  return {
    _id: eventId,
    ownerId,
    childName: "Test Child",
    eventDate: "2027-01-15",
    timezone: "Asia/Kolkata",
    theme: "SPACE",
    status,
    invitationTokens: [
      {
        hash: "a".repeat(64),
        keyVersion: "v1",
        tokenVersion: 1,
        status: "CURRENT",
        validUntil: null,
      },
    ],
    galleryTokens: [],
    archiveAt: new Date("2027-01-22T00:00:00.000Z"),
    archivedAt: null,
    deletedAt: null,
    purgeAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function membership(userId: ObjectId, role: "OWNER" | "CO_ORGANIZER") {
  return {
    _id: new ObjectId(),
    eventId,
    userId,
    email: `${role.toLowerCase()}@example.com`,
    updatedAt: now,
    role,
    status: "ACTIVE",
  };
}

function lock(userId: ObjectId, event: ObjectId, role: "OWNER" | "CO_ORGANIZER") {
  return { _id: new ObjectId(), userId, eventId: event, role, createdAt: now, updatedAt: now };
}

describe("event lifecycle service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.withMongoTransaction.mockImplementation(async (operation) =>
      operation(mocks.database, mocks.session),
    );
    mocks.getDatabase.mockResolvedValue(mocks.database);
    mocks.database.collection.mockReturnValue({ findOne: vi.fn() });
    mocks.getOrganizerProfileByGoogleSubject.mockResolvedValue({ id: ownerId.toHexString() });
    mocks.updateEventIfStatus.mockResolvedValue(true);
    mocks.deleteActiveEventMembershipsByEvent.mockResolvedValue(2);
    mocks.findActiveEventMembershipsByEvent.mockResolvedValue([
      lock(ownerId, eventId, "OWNER"),
      lock(coOrganizerId, eventId, "CO_ORGANIZER"),
    ]);
    mocks.findEventMembersByEvent.mockResolvedValue([
      membership(ownerId, "OWNER"),
      membership(coOrganizerId, "CO_ORGANIZER"),
    ]);
  });

  describe("organizer details", () => {
    const input = { eventId: eventId.toHexString(), googleSubject: ownerSubject };
    const patch = { eventDate: "2027-01-13", timezone: "UTC", childName: "Updated" };
    beforeEach(() => {
      mocks.findEventById.mockResolvedValue(eventFixture());
      mocks.findEventMemberByEventAndUser.mockResolvedValue(membership(ownerId, "OWNER"));
      mocks.updateEventMember.mockResolvedValue(true);
    });
    it.each([0, 1])("rejects archive time at or before now (offset %i)", async (offset) => {
      await expect(patchEvent({ ...input, patch }, new Date(+now + offset))).rejects.toMatchObject({
        code: "EVENT_ALREADY_ARCHIVED",
      });
      expect(mocks.updateEventIfStatus).not.toHaveBeenCalled();
      expect(mocks.updateEventMember).not.toHaveBeenCalled();
      expect(mocks.deleteActiveEventMembershipsByEvent).not.toHaveBeenCalled();
    });
    it("allows an owner edit one millisecond before the new deadline", async () => {
      const before = new Date(+now - 1);
      const details = await getEventDetails(input, before);
      expect(details.role).toBe("OWNER");
      expect(JSON.stringify(details)).not.toMatch(/tokens/i);
      await expect(patchEvent({ ...input, patch }, before)).resolves.toMatchObject(patch);
      expect(mocks.updateEventIfStatus).toHaveBeenCalledWith(
        mocks.database,
        input.eventId,
        "ACTIVE",
        { ...patch, archiveAt: now },
        mocks.session,
        new Date(+now + 1),
      );
    });
    it("limits co-organizers to theme and partial venue changes", async () => {
      mocks.getOrganizerProfileByGoogleSubject.mockResolvedValue({
        id: coOrganizerId.toHexString(),
      });
      mocks.findEventMemberByEventAndUser.mockResolvedValue(
        membership(coOrganizerId, "CO_ORGANIZER"),
      );
      mocks.findEventById.mockResolvedValue({ ...eventFixture(), venue: { address: "Road" } });
      expect((await getEventDetails(input, now)).role).toBe("CO_ORGANIZER");
      for (const [key, value] of Object.entries(patch))
        await expect(
          patchEvent({ ...input, patch: { theme: "princess", [key]: value } }, now),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(mocks.updateEventIfStatus).not.toHaveBeenCalled();
      await expect(
        patchEvent({ ...input, patch: { theme: "princess", venue: { name: "Hall" } } }, now),
      ).resolves.toMatchObject({ theme: "princess", venue: { name: "Hall", address: "Road" } });
    });
    it.each(["PENDING", "REMOVED", null])("denies membership %s", async (status) => {
      mocks.findEventMemberByEventAndUser.mockResolvedValue(
        status ? { ...membership(ownerId, "OWNER"), status } : null,
      );
      for (const op of [
        () => getEventDetails(input, now),
        () => patchEvent({ ...input, patch }, now),
      ])
        await expect(op()).rejects.toMatchObject({ code: "EVENT_NOT_FOUND" });
    });
    it.each(["ACTIVE", "ARCHIVED", "DELETED"] as const)(
      "protects expired or hidden %s events",
      async (status) => {
        mocks.findEventById.mockResolvedValue({ ...eventFixture(status), archiveAt: now });
        if (status === "DELETED")
          await expect(getEventDetails(input, now)).rejects.toMatchObject({
            code: "EVENT_NOT_FOUND",
          });
        else
          await expect(getEventDetails(input, now)).resolves.toMatchObject({ status: "ARCHIVED" });
        await expect(patchEvent({ ...input, patch }, now)).rejects.toMatchObject({
          code: status === "DELETED" ? "EVENT_NOT_FOUND" : "EVENT_NOT_ACTIVE",
        });
      },
    );
    it("rejects invalid input before writing", async () => {
      await expect(
        patchEvent({ ...input, patch: { timezone: "Invalid/Zone" } }, now),
      ).rejects.toMatchObject({ name: "ZodError" });
      expect(mocks.updateEventIfStatus).not.toHaveBeenCalled();
    });
  });
  it("archives at the inclusive deadline and releases the matching organizer locks", async () => {
    const event = eventFixture();
    mocks.findEventById.mockResolvedValue(event);
    const before = new Date(event.archiveAt!.getTime() - 1);
    await expect(archiveEventIfDue(eventId.toHexString(), before)).resolves.toBe(false);
    expect(mocks.deleteActiveEventMembershipsByEvent).not.toHaveBeenCalled();

    await expect(archiveEventIfDue(eventId.toHexString(), event.archiveAt!)).resolves.toBe(true);
    expect(mocks.deleteActiveEventMembershipsByEvent).toHaveBeenCalledWith(
      mocks.database,
      eventId,
      mocks.session,
    );
    expect(mocks.updateEventIfStatus).toHaveBeenCalledWith(
      mocks.database,
      eventId.toHexString(),
      "ACTIVE",
      { status: "ARCHIVED", archivedAt: event.archiveAt },
      mocks.session,
      event.archiveAt,
    );
  });

  it("soft-deletes an active event in one transaction and releases both locks", async () => {
    const event = eventFixture();
    mocks.findEventByIdAndOwner.mockResolvedValue(event);
    mocks.deleteActiveEventMembershipsByEvent.mockResolvedValue(2);

    const deleted = await deleteEvent(
      { eventId: eventId.toHexString(), googleSubject: ownerSubject },
      now,
    );
    expect(deleted.status).toBe("DELETED");
    expect(deleted.deletedAt).toEqual(now);
    expect(deleted.purgeAt?.getTime()).toBe(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    expect(mocks.deleteActiveEventMembershipsByEvent).toHaveBeenCalledOnce();
    expect(mocks.updateEventIfStatus).toHaveBeenCalledOnce();
  });

  it("refuses restoration if any active organizer has another event lock", async () => {
    const event = {
      ...eventFixture("DELETED"),
      deletedAt: new Date(now.getTime() - 1_000),
      purgeAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
    };
    mocks.findEventByIdAndOwner.mockResolvedValue(event);
    mocks.findActiveEventMembershipsByEvent.mockResolvedValue([]);
    mocks.findActiveEventMembershipsByUser.mockImplementation(
      async (_database: unknown, userId: ObjectId) =>
        userId.equals(coOrganizerId) ? [lock(coOrganizerId, new ObjectId(), "CO_ORGANIZER")] : [],
    );

    await expect(
      restoreEvent({ eventId: eventId.toHexString(), googleSubject: ownerSubject }, now),
    ).rejects.toMatchObject({ code: "ACTIVE_EVENT_CONFLICT" });
    expect(mocks.insertActiveEventMembership).not.toHaveBeenCalled();
    expect(mocks.updateEventIfStatus).not.toHaveBeenCalled();
  });

  it("reacquires owner and co-organizer locks atomically before archiveAt", async () => {
    const event = {
      ...eventFixture("DELETED"),
      deletedAt: new Date(now.getTime() - 1_000),
      purgeAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
    };
    mocks.findEventByIdAndOwner.mockResolvedValue(event);
    mocks.findActiveEventMembershipsByEvent.mockResolvedValue([]);
    mocks.findActiveEventMembershipsByUser.mockResolvedValue([]);

    const restored = await restoreEvent(
      { eventId: eventId.toHexString(), googleSubject: ownerSubject },
      now,
    );
    expect(restored.status).toBe("ACTIVE");
    expect(mocks.insertActiveEventMembership).toHaveBeenCalledTimes(2);
    expect(mocks.updateEventIfStatus).toHaveBeenCalledWith(
      mocks.database,
      eventId.toHexString(),
      "DELETED",
      { status: "ACTIVE", deletedAt: null, purgeAt: null },
      mocks.session,
      now,
    );
  });

  it("restores to archived at archiveAt without creating active-event locks", async () => {
    const event = {
      ...eventFixture("DELETED"),
      archiveAt: new Date(now.getTime()),
      deletedAt: new Date(now.getTime() - 1_000),
      purgeAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
    };
    mocks.findEventByIdAndOwner.mockResolvedValue(event);
    mocks.findActiveEventMembershipsByEvent.mockResolvedValue([]);

    const restored = await restoreEvent(
      { eventId: eventId.toHexString(), googleSubject: ownerSubject },
      now,
    );
    expect(restored.status).toBe("ARCHIVED");
    expect(mocks.insertActiveEventMembership).not.toHaveBeenCalled();
    expect(mocks.updateEventIfStatus).toHaveBeenCalledWith(
      mocks.database,
      eventId.toHexString(),
      "DELETED",
      {
        status: "ARCHIVED",
        deletedAt: null,
        purgeAt: null,
        archivedAt: now,
      },
      mocks.session,
      now,
    );
  });

  it("rotates invitation tokens with a 24-hour previous-token window without returning metadata", async () => {
    const event = eventFixture();
    mocks.findEventByIdAndOwner.mockResolvedValue(event);
    mocks.getConfiguredEventTokenKeyring.mockReturnValue({ activeKeyVersion: "v1", keys: {} });
    mocks.generateEventToken.mockResolvedValue({
      token: "Q".repeat(43),
      metadata: {
        eventId: eventId.toHexString(),
        purpose: "invitation",
        keyVersion: "v1",
        tokenVersion: 2,
        hash: "b".repeat(64),
        status: "CURRENT",
        validUntil: null,
      },
    });
    mocks.getServerEnv.mockReturnValue({ APP_BASE_URL: "https://party.example" });

    const result = await rotateInvitationLink(
      { eventId: eventId.toHexString(), googleSubject: ownerSubject },
      now,
    );
    expect(result.url).toContain("/api/v1/public/invitations/");
    expect(result.url).toContain("Q".repeat(43));
    expect(result.previousValidUntil).toEqual(new Date(now.getTime() + 24 * 60 * 60 * 1000));
    expect(JSON.stringify(result)).not.toContain("hash");
    const update = mocks.updateEventIfStatus.mock.calls[0]?.[3] as {
      invitationTokens: Array<{ status: string; validUntil?: Date | null }>;
    };
    expect(update.invitationTokens).toHaveLength(2);
    expect(update.invitationTokens[0]).toMatchObject({
      status: "PREVIOUS",
      validUntil: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    });
    expect(update.invitationTokens[1]).toMatchObject({ status: "CURRENT", validUntil: null });
  });
});
