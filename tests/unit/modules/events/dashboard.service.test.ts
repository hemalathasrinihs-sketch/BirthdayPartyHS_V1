import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizerProfileByGoogleSubject: vi.fn(),
  getDatabase: vi.fn(),
  findActiveEventMembersByUser: vi.fn(),
  findActiveEventMembersByEvents: vi.fn(),
  findEventsByIds: vi.fn(),
}));

vi.mock("@/modules/users/users.service", () => ({
  getOrganizerProfileByGoogleSubject: mocks.getOrganizerProfileByGoogleSubject,
}));
vi.mock("@/server/db/mongodb", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/modules/events/events.repository", () => ({ findEventsByIds: mocks.findEventsByIds }));
vi.mock("@/modules/memberships/memberships.repository", () => ({
  findActiveEventMembersByEvents: mocks.findActiveEventMembersByEvents,
  findActiveEventMembersByUser: mocks.findActiveEventMembersByUser,
}));

import { getOrganizerDashboard } from "@/modules/events/dashboard.service";
import type { EventDocument } from "@/modules/events/events.types";
import type { EventMemberDocument } from "@/modules/memberships/memberships.repository";

const now = new Date("2027-01-20T12:00:00.000Z");
const organizerId = new ObjectId();
const activeId = new ObjectId();
const archivedId = new ObjectId();
const deletedId = new ObjectId();
const database = {};

function membership(
  eventId: ObjectId,
  role: "OWNER" | "CO_ORGANIZER",
  userId = organizerId,
): EventMemberDocument {
  return {
    _id: new ObjectId(),
    eventId,
    userId,
    email: role === "OWNER" ? "owner@example.com" : "co@example.com",
    role,
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  };
}

function eventFixture(
  id: ObjectId,
  ownerId: ObjectId,
  status: EventDocument["status"],
): EventDocument {
  return {
    _id: id,
    ownerId,
    childName: "Avery",
    eventDate: "2027-01-15",
    timezone: "Asia/Kolkata",
    theme: "SPACE",
    status,
    invitationTokens: [],
    galleryTokens: [],
    archiveAt: status === "ACTIVE" ? new Date("2027-01-22T00:00:00.000Z") : now,
    archivedAt: null,
    deletedAt: status === "DELETED" ? new Date("2027-01-19T00:00:00.000Z") : null,
    purgeAt: status === "DELETED" ? new Date("2027-02-18T00:00:00.000Z") : null,
    createdAt: now,
    updatedAt: now,
  };
}

describe("organizer dashboard service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizerProfileByGoogleSubject.mockResolvedValue({
      id: organizerId.toHexString(),
      email: "organizer@example.com",
      displayName: "Taylor",
    });
    mocks.getDatabase.mockResolvedValue(database);
    mocks.findActiveEventMembersByUser.mockResolvedValue([]);
    mocks.findActiveEventMembersByEvents.mockResolvedValue([]);
    mocks.findEventsByIds.mockResolvedValue([]);
  });

  it("resolves the internal user, returns owner events and computes overdue archival state", async () => {
    const memberships = [
      membership(activeId, "OWNER"),
      membership(archivedId, "OWNER"),
      membership(deletedId, "OWNER"),
    ];
    mocks.findActiveEventMembersByUser.mockResolvedValue(memberships);
    mocks.findEventsByIds.mockResolvedValue([
      eventFixture(activeId, organizerId, "ACTIVE"),
      eventFixture(archivedId, organizerId, "ARCHIVED"),
      eventFixture(deletedId, organizerId, "DELETED"),
    ]);
    mocks.findActiveEventMembersByEvents.mockResolvedValue(memberships);

    const dashboard = await getOrganizerDashboard("google-subject", now);

    expect(mocks.getOrganizerProfileByGoogleSubject).toHaveBeenCalledWith("google-subject");
    expect(mocks.findActiveEventMembersByUser).toHaveBeenCalledWith(database, organizerId);
    expect(dashboard.organizerName).toBe("Taylor");
    expect(dashboard.activeEvents).toHaveLength(1);
    expect(dashboard.activeEvents[0].role).toBe("OWNER");
    expect(dashboard.archivedEvents).toHaveLength(1);
    expect(dashboard.deletedEvents).toMatchObject([
      { id: deletedId.toHexString(), canRestore: true },
    ]);
    expect(dashboard.canSeeDeletedEvents).toBe(true);
  });

  it("does not show deleted events to co-organizers and handles users with no events", async () => {
    const memberships = [
      membership(activeId, "CO_ORGANIZER"),
      membership(deletedId, "CO_ORGANIZER"),
    ];
    mocks.findActiveEventMembersByUser.mockResolvedValue(memberships);
    mocks.findEventsByIds.mockResolvedValue([
      eventFixture(activeId, new ObjectId(), "ACTIVE"),
      eventFixture(deletedId, new ObjectId(), "DELETED"),
    ]);

    const dashboard = await getOrganizerDashboard("google-co-subject", now);
    expect(dashboard.activeEvents).toHaveLength(1);
    expect(dashboard.deletedEvents).toHaveLength(0);
    expect(dashboard.canSeeDeletedEvents).toBe(false);

    mocks.findActiveEventMembersByUser.mockResolvedValue([]);
    mocks.findEventsByIds.mockResolvedValue([]);
    const empty = await getOrganizerDashboard("google-co-subject", now);
    expect(empty.activeEvents).toHaveLength(0);
    expect(empty.archivedEvents).toHaveLength(0);
    expect(empty.deletedEvents).toHaveLength(0);
  });

  it("shows expired deleted events without offering restoration", async () => {
    const member = membership(deletedId, "OWNER");
    mocks.findActiveEventMembersByUser.mockResolvedValue([member]);
    const event = eventFixture(deletedId, organizerId, "DELETED");
    event.deletedAt = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    event.purgeAt = now;
    mocks.findEventsByIds.mockResolvedValue([event]);
    mocks.findActiveEventMembersByEvents.mockResolvedValue([member]);

    const dashboard = await getOrganizerDashboard("google-subject", now);
    expect(dashboard.deletedEvents[0].canRestore).toBe(false);
  });

  it("keeps malformed deleted records visible to the Owner but fails restoration closed", async () => {
    const member = membership(deletedId, "OWNER");
    const event = eventFixture(deletedId, organizerId, "DELETED");
    event.deletedAt = null;
    event.purgeAt = null;
    mocks.findActiveEventMembersByUser.mockResolvedValue([member]);
    mocks.findEventsByIds.mockResolvedValue([event]);
    mocks.findActiveEventMembersByEvents.mockResolvedValue([member]);

    const dashboard = await getOrganizerDashboard("google-subject", now);
    expect(dashboard.deletedEvents).toMatchObject([
      { canRestore: false, deletedAt: null, purgeAt: null },
    ]);
  });

  it("shows an event as archived once its configured archive instant is reached", async () => {
    const member = membership(activeId, "CO_ORGANIZER");
    const event = eventFixture(activeId, new ObjectId(), "ACTIVE");
    event.archiveAt = new Date(now.getTime());
    mocks.findActiveEventMembersByUser.mockResolvedValue([member]);
    mocks.findEventsByIds.mockResolvedValue([event]);
    mocks.findActiveEventMembersByEvents.mockResolvedValue([member]);

    const dashboard = await getOrganizerDashboard("google-co-subject", now);
    expect(dashboard.activeEvents).toHaveLength(0);
    expect(dashboard.archivedEvents).toMatchObject([
      { id: activeId.toHexString(), status: "ARCHIVED" },
    ]);
  });

  it("fails closed when the authenticated user profile cannot be resolved", async () => {
    mocks.getOrganizerProfileByGoogleSubject.mockResolvedValue(null);
    await expect(getOrganizerDashboard("unknown-subject", now)).rejects.toMatchObject({
      code: "USER_NOT_FOUND",
    });
    expect(mocks.findActiveEventMembersByUser).not.toHaveBeenCalled();
  });
});
