import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  getDatabase: vi.fn(),
  getProfile: vi.fn(),
  membersByEmail: vi.fn(),
  activeLocks: vi.fn(),
  insertMember: vi.fn(),
  insertLock: vi.fn(),
  updateMember: vi.fn(),
  memberById: vi.fn(),
  deleteLock: vi.fn(),
}));
vi.mock("@/server/db/mongodb", () => ({
  withMongoTransaction: mocks.transaction,
  getDatabase: mocks.getDatabase,
}));
vi.mock("@/modules/users/users.service", () => ({
  getOrganizerProfileByGoogleSubject: mocks.getProfile,
}));
vi.mock("@/modules/memberships/memberships.repository", () => ({
  deleteActiveEventMembershipByUserAndEvent: mocks.deleteLock,
  findActiveEventMembershipsByUser: mocks.activeLocks,
  findEventMemberById: mocks.memberById,
  findEventMembersByEventAndEmail: mocks.membersByEmail,
  insertActiveEventMembership: mocks.insertLock,
  insertEventMember: mocks.insertMember,
  updateEventMember: mocks.updateMember,
}));
import {
  acceptCoOrganizerInvitation,
  inviteCoOrganizer,
  removeCoOrganizer,
} from "@/modules/memberships/memberships.service";

const eventId = new ObjectId();
const ownerId = new ObjectId();
const inviteeId = new ObjectId();
const otherUserId = new ObjectId();
const memberId = new ObjectId();
const now = new Date("2026-12-10T00:00:00Z");
const activeEvent = {
  _id: eventId,
  ownerId,
  status: "ACTIVE",
  archiveAt: new Date("2026-12-20T00:00:00Z"),
};
let eventDocument: typeof activeEvent | null;
const eventCollection = {
  findOne: vi.fn(async (query: { ownerId?: ObjectId }) => {
    if (query.ownerId) return eventDocument?.ownerId.equals(query.ownerId) ? eventDocument : null;
    return eventDocument;
  }),
};
const database = { collection: vi.fn(() => eventCollection) };
const session = {};

describe("memberships service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventDocument = activeEvent;
    mocks.transaction.mockImplementation(async (callback) => callback(database, session));
    mocks.getDatabase.mockResolvedValue(database);
    mocks.getProfile.mockImplementation(async (subject: string) => ({
      id: subject === "owner-subject" ? ownerId.toHexString() : inviteeId.toHexString(),
      email: subject === "owner-subject" ? "owner@example.com" : "co@example.com",
      displayName: "Organizer",
      profileImage: null,
    }));
    mocks.membersByEmail.mockResolvedValue([]);
    mocks.activeLocks.mockResolvedValue([]);
    mocks.updateMember.mockResolvedValue(true);
    mocks.insertLock.mockResolvedValue(undefined);
    mocks.deleteLock.mockResolvedValue(true);
  });

  it("creates an unlinked pending invitation and reuses a pending record", async () => {
    const pending = {
      _id: memberId,
      eventId,
      userId: null,
      email: "co@example.com",
      role: "CO_ORGANIZER",
      status: "PENDING",
    };
    mocks.insertMember.mockResolvedValue(pending);
    await expect(
      inviteCoOrganizer(
        {
          eventId: eventId.toHexString(),
          googleSubject: "owner-subject",
          email: " CO@example.com ",
        },
        now,
      ),
    ).resolves.toBe(pending);
    expect(mocks.insertMember).toHaveBeenCalledWith(
      database,
      expect.objectContaining({ userId: null, email: "co@example.com", status: "PENDING" }),
      session,
    );
    expect(mocks.getProfile).toHaveBeenCalledExactlyOnceWith("owner-subject");
    mocks.membersByEmail.mockResolvedValue([pending]);
    await expect(
      inviteCoOrganizer(
        { eventId: eventId.toHexString(), googleSubject: "owner-subject", email: "co@example.com" },
        now,
      ),
    ).resolves.toBe(pending);
    expect(mocks.insertMember).toHaveBeenCalledOnce();
  });

  it("returns an existing active co-organizer unchanged", async () => {
    const active = {
      _id: memberId,
      eventId,
      userId: inviteeId,
      email: "co@example.com",
      role: "CO_ORGANIZER",
      status: "ACTIVE",
    };
    mocks.membersByEmail.mockResolvedValue([active]);
    await expect(
      inviteCoOrganizer(
        { eventId: eventId.toHexString(), googleSubject: "owner-subject", email: "co@example.com" },
        now,
      ),
    ).resolves.toBe(active);
    expect(mocks.updateMember).not.toHaveBeenCalled();
    expect(mocks.insertMember).not.toHaveBeenCalled();
  });

  it("reinvites a removed member on the same record and clears prior identity and timestamps", async () => {
    const removed = {
      _id: memberId,
      eventId,
      userId: inviteeId,
      email: "co@example.com",
      role: "CO_ORGANIZER",
      status: "REMOVED",
      joinedAt: new Date("2026-12-01T00:00:00Z"),
      removedAt: new Date("2026-12-05T00:00:00Z"),
    };
    mocks.membersByEmail.mockResolvedValue([removed]);
    await expect(
      inviteCoOrganizer(
        { eventId: eventId.toHexString(), googleSubject: "owner-subject", email: "co@example.com" },
        now,
      ),
    ).resolves.toMatchObject({
      _id: memberId,
      userId: null,
      status: "PENDING",
      invitedAt: now,
      joinedAt: null,
      removedAt: null,
    });
    expect(mocks.updateMember).toHaveBeenCalledWith(
      database,
      memberId,
      { userId: null, status: "PENDING", invitedAt: now, joinedAt: null, removedAt: null },
      session,
      now,
    );
    expect(mocks.insertMember).not.toHaveBeenCalled();
  });

  it("allows only the Owner to invite", async () => {
    eventDocument = { ...activeEvent, ownerId: otherUserId };
    await expect(
      inviteCoOrganizer(
        { eventId: eventId.toHexString(), googleSubject: "owner-subject", email: "co@example.com" },
        now,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.insertMember).not.toHaveBeenCalled();
  });

  it("rejects sign-in without an explicit matching invitation", async () => {
    await expect(
      acceptCoOrganizerInvitation(
        { eventId: eventId.toHexString(), googleSubject: "invitee-subject" },
        now,
      ),
    ).rejects.toMatchObject({ code: "INVITATION_NOT_FOUND" });
    expect(mocks.updateMember).not.toHaveBeenCalled();
  });

  it("accepts a matching normalized verified email and inserts the internal user ID lock", async () => {
    mocks.getProfile.mockResolvedValue({
      id: inviteeId.toHexString(),
      email: " CO@example.com ",
      displayName: "Invitee",
      profileImage: null,
    });
    const pending = {
      _id: memberId,
      eventId,
      userId: null,
      email: "co@example.com",
      role: "CO_ORGANIZER",
      status: "PENDING",
    };
    mocks.membersByEmail.mockResolvedValue([pending]);
    await expect(
      acceptCoOrganizerInvitation(
        { eventId: eventId.toHexString(), googleSubject: "invitee-subject" },
        now,
      ),
    ).resolves.toMatchObject({ userId: inviteeId, status: "ACTIVE" });
    expect(mocks.updateMember).toHaveBeenCalledWith(
      database,
      memberId,
      expect.objectContaining({ userId: inviteeId, status: "ACTIVE" }),
      session,
      now,
    );
    expect(mocks.insertLock).toHaveBeenCalledWith(
      database,
      expect.objectContaining({ userId: inviteeId, eventId, role: "CO_ORGANIZER" }),
      session,
    );
  });

  it("rejects an invitation already linked to a different internal user", async () => {
    mocks.membersByEmail.mockResolvedValue([
      {
        _id: memberId,
        userId: otherUserId,
        email: "co@example.com",
        role: "CO_ORGANIZER",
        status: "PENDING",
      },
    ]);
    await expect(
      acceptCoOrganizerInvitation(
        { eventId: eventId.toHexString(), googleSubject: "invitee-subject" },
        now,
      ),
    ).rejects.toMatchObject({ code: "INVITATION_ALREADY_ACCEPTED" });
    expect(mocks.updateMember).not.toHaveBeenCalled();
  });

  it("rejects another active-event lock and leaves the invitation pending", async () => {
    mocks.membersByEmail.mockResolvedValue([
      {
        _id: memberId,
        userId: null,
        email: "co@example.com",
        role: "CO_ORGANIZER",
        status: "PENDING",
      },
    ]);
    mocks.activeLocks.mockResolvedValue([
      { userId: inviteeId, eventId: new ObjectId(), role: "CO_ORGANIZER" },
    ]);
    await expect(
      acceptCoOrganizerInvitation(
        { eventId: eventId.toHexString(), googleSubject: "invitee-subject" },
        now,
      ),
    ).rejects.toMatchObject({ code: "ACTIVE_EVENT_CONFLICT" });
    expect(mocks.updateMember).not.toHaveBeenCalled();
  });

  it("returns idempotent success for an already active matching member and lock", async () => {
    const active = {
      _id: memberId,
      eventId,
      userId: inviteeId,
      email: "co@example.com",
      role: "CO_ORGANIZER",
      status: "ACTIVE",
    };
    mocks.membersByEmail.mockResolvedValue([active]);
    mocks.activeLocks.mockResolvedValue([{ userId: inviteeId, eventId, role: "CO_ORGANIZER" }]);
    await expect(
      acceptCoOrganizerInvitation(
        { eventId: eventId.toHexString(), googleSubject: "invitee-subject" },
        now,
      ),
    ).resolves.toBe(active);
    expect(mocks.updateMember).not.toHaveBeenCalled();
    expect(mocks.insertLock).not.toHaveBeenCalled();
  });

  it("re-reads committed acceptance after a transaction race", async () => {
    const active = {
      _id: memberId,
      eventId,
      userId: inviteeId,
      email: "co@example.com",
      role: "CO_ORGANIZER",
      status: "ACTIVE",
    };
    mocks.transaction.mockRejectedValue(new Error("transaction conflict"));
    mocks.membersByEmail.mockResolvedValue([active]);
    mocks.activeLocks.mockResolvedValue([{ userId: inviteeId, eventId, role: "CO_ORGANIZER" }]);
    await expect(
      acceptCoOrganizerInvitation(
        { eventId: eventId.toHexString(), googleSubject: "invitee-subject" },
        now,
      ),
    ).resolves.toMatchObject({ status: "ACTIVE", userId: inviteeId });
    expect(mocks.getDatabase).toHaveBeenCalledOnce();
  });

  it("rejects a concurrent acceptance committed by a different user", async () => {
    const active = {
      _id: memberId,
      eventId,
      userId: otherUserId,
      email: "co@example.com",
      role: "CO_ORGANIZER",
      status: "ACTIVE",
    };
    mocks.transaction.mockRejectedValue(new Error("transaction conflict"));
    mocks.membersByEmail.mockResolvedValue([active]);
    mocks.activeLocks.mockResolvedValue([]);
    await expect(
      acceptCoOrganizerInvitation(
        { eventId: eventId.toHexString(), googleSubject: "invitee-subject" },
        now,
      ),
    ).rejects.toMatchObject({ code: "INVITATION_ALREADY_ACCEPTED" });
  });

  it.each([
    ["archived", { ...activeEvent, status: "ARCHIVED" }],
    ["expired", { ...activeEvent, archiveAt: new Date("2026-12-09T00:00:00Z") }],
    ["missing archive date", { ...activeEvent, archiveAt: null }],
    ["invalid archive date", { ...activeEvent, archiveAt: new Date(Number.NaN) }],
    ["missing", null],
  ])("rejects %s events for every membership operation", async (_label, event) => {
    eventDocument = event as typeof activeEvent;
    await expect(
      inviteCoOrganizer(
        { eventId: eventId.toHexString(), googleSubject: "owner-subject", email: "co@example.com" },
        now,
      ),
    ).rejects.toMatchObject({ code: "EVENT_NOT_ACTIVE" });
    await expect(
      acceptCoOrganizerInvitation(
        { eventId: eventId.toHexString(), googleSubject: "invitee-subject" },
        now,
      ),
    ).rejects.toMatchObject({ code: "EVENT_NOT_ACTIVE" });
    await expect(
      removeCoOrganizer(
        {
          eventId: eventId.toHexString(),
          googleSubject: "owner-subject",
          membershipId: memberId.toHexString(),
        },
        now,
      ),
    ).rejects.toMatchObject({ code: "EVENT_NOT_ACTIVE" });
    expect(mocks.updateMember).not.toHaveBeenCalled();
    expect(mocks.insertMember).not.toHaveBeenCalled();
    expect(mocks.deleteLock).not.toHaveBeenCalled();
  });

  it("does not allow removing the Owner membership", async () => {
    mocks.memberById.mockResolvedValue({
      _id: memberId,
      eventId,
      userId: ownerId,
      role: "OWNER",
      status: "ACTIVE",
    });
    await expect(
      removeCoOrganizer(
        {
          eventId: eventId.toHexString(),
          googleSubject: "owner-subject",
          membershipId: memberId.toHexString(),
        },
        now,
      ),
    ).rejects.toMatchObject({ code: "MEMBERSHIP_NOT_FOUND" });
    expect(mocks.deleteLock).not.toHaveBeenCalled();
  });

  it("allows only the Owner to remove a co-organizer", async () => {
    mocks.getProfile.mockResolvedValue({
      id: otherUserId.toHexString(),
      email: "other@example.com",
      displayName: "Other",
      profileImage: null,
    });
    await expect(
      removeCoOrganizer(
        {
          eventId: eventId.toHexString(),
          googleSubject: "other-subject",
          membershipId: memberId.toHexString(),
        },
        now,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.memberById).not.toHaveBeenCalled();
  });

  it("releases exactly the co-organizer lock before removal", async () => {
    mocks.memberById.mockResolvedValue({
      _id: memberId,
      eventId,
      userId: inviteeId,
      role: "CO_ORGANIZER",
      status: "ACTIVE",
    });
    mocks.activeLocks.mockResolvedValue([{ userId: inviteeId, eventId, role: "CO_ORGANIZER" }]);
    await expect(
      removeCoOrganizer(
        {
          eventId: eventId.toHexString(),
          googleSubject: "owner-subject",
          membershipId: memberId.toHexString(),
        },
        now,
      ),
    ).resolves.toBeUndefined();
    expect(mocks.deleteLock).toHaveBeenCalledWith(
      database,
      inviteeId,
      eventId,
      "CO_ORGANIZER",
      session,
    );
    expect(mocks.updateMember).toHaveBeenCalledWith(
      database,
      memberId,
      { status: "REMOVED", removedAt: now },
      session,
      now,
    );
  });

  it.each([
    ["missing", []],
    ["wrong role", [{ userId: inviteeId, eventId, role: "OWNER" }]],
    ["wrong event", [{ userId: inviteeId, eventId: new ObjectId(), role: "CO_ORGANIZER" }]],
  ])("rolls removal back for a %s lock", async (_label, locks) => {
    mocks.memberById.mockResolvedValue({
      _id: memberId,
      eventId,
      userId: inviteeId,
      role: "CO_ORGANIZER",
      status: "ACTIVE",
    });
    mocks.activeLocks.mockResolvedValue(locks);
    await expect(
      removeCoOrganizer(
        {
          eventId: eventId.toHexString(),
          googleSubject: "owner-subject",
          membershipId: memberId.toHexString(),
        },
        now,
      ),
    ).rejects.toMatchObject({ code: "MEMBERSHIP_INVARIANT" });
    expect(mocks.deleteLock).not.toHaveBeenCalled();
    expect(mocks.updateMember).not.toHaveBeenCalled();
  });
});
