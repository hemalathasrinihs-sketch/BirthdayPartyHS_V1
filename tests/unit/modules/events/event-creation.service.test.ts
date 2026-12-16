import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  database: {},
  session: {},
  getDatabase: vi.fn(),
  transaction: vi.fn(),
  getOrganizerProfileByGoogleSubject: vi.fn(),
  findActiveEventMembershipsByUser: vi.fn(),
  findEventCreationIdempotencyRecord: vi.fn(),
  deleteExpiredEventCreationIdempotencyRecord: vi.fn(),
  insertEventCreationIdempotencyRecord: vi.fn(),
  insertEvent: vi.fn(),
  insertEventMember: vi.fn(),
  insertActiveEventMembership: vi.fn(),
  generateEventToken: vi.fn(),
  getConfiguredEventTokenKeyring: vi.fn(),
  getServerEnv: vi.fn(),
}));

vi.mock("@/server/db/mongodb", () => ({
  getDatabase: mocks.getDatabase,
  withMongoTransaction: mocks.transaction,
}));
vi.mock("@/modules/users/users.service", () => ({
  getOrganizerProfileByGoogleSubject: mocks.getOrganizerProfileByGoogleSubject,
}));
vi.mock("@/modules/events/events.repository", () => ({
  findEventById: vi.fn(),
  findEventByIdAndOwner: vi.fn(),
  findEventsDueForArchive: vi.fn(),
  insertEvent: mocks.insertEvent,
  updateEventIfStatus: vi.fn(),
}));
vi.mock("@/modules/events/event-creation-idempotency.repository", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/modules/events/event-creation-idempotency.repository")
  >()),
  deleteExpiredEventCreationIdempotencyRecord: mocks.deleteExpiredEventCreationIdempotencyRecord,
  findEventCreationIdempotencyRecord: mocks.findEventCreationIdempotencyRecord,
  hashCanonicalEventCreationRequest: (request: string) => `hash:${request}`,
  insertEventCreationIdempotencyRecord: mocks.insertEventCreationIdempotencyRecord,
}));
vi.mock("@/modules/memberships/memberships.repository", () => ({
  deleteActiveEventMembershipsByEvent: vi.fn(),
  findActiveEventMembershipsByEvent: vi.fn(),
  findActiveEventMembershipsByUser: mocks.findActiveEventMembershipsByUser,
  findEventMembersByEvent: vi.fn(),
  insertActiveEventMembership: mocks.insertActiveEventMembership,
  insertEventMember: mocks.insertEventMember,
}));
vi.mock("@/server/security/event-tokens", () => ({
  generateEventToken: mocks.generateEventToken,
  getConfiguredEventTokenKeyring: mocks.getConfiguredEventTokenKeyring,
  hashEventToken: vi.fn(),
  verifyEventToken: vi.fn(),
}));
vi.mock("@/server/config/env", () => ({ getServerEnv: mocks.getServerEnv }));

import { createEvent } from "@/modules/events/events.service";
import { getEventArchiveAt } from "@/server/time/event-lifecycle";

const ownerId = new ObjectId();
const now = new Date("2098-12-01T00:00:00.000Z");
const key = "4bcb409a-81b5-47a7-9ae8-6f9ac9b65708";
const eventInput = {
  childName: "Aarav",
  eventDate: "2099-01-15",
  timezone: "Asia/Kolkata",
  theme: "superhero",
  venue: { name: "Community Hall", address: "Coimbatore" },
};
const session = {};

function token(purpose: "invitation" | "gallery", hash: string) {
  return {
    token: `${purpose}-plain-token`,
    metadata: {
      eventId: "generated-event-id",
      purpose,
      hash,
      keyVersion: "test-v1",
      tokenVersion: 1,
      ...(purpose === "invitation" ? { status: "CURRENT", validUntil: null } : {}),
    },
  };
}

describe("createEvent", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getDatabase.mockResolvedValue(mocks.database);
    mocks.getOrganizerProfileByGoogleSubject.mockResolvedValue({
      id: ownerId.toHexString(),
      email: " Owner@Example.COM ",
      displayName: "Owner",
      profileImage: null,
    });
    mocks.findActiveEventMembershipsByUser.mockResolvedValue([]);
    mocks.findEventCreationIdempotencyRecord.mockResolvedValue(null);
    mocks.transaction.mockImplementation(
      async (operation: (database: unknown, transactionSession: unknown) => Promise<unknown>) =>
        operation(mocks.database, session),
    );
    mocks.generateEventToken
      .mockResolvedValueOnce(token("invitation", "a".repeat(64)))
      .mockResolvedValueOnce(token("gallery", "b".repeat(64)));
    mocks.getConfiguredEventTokenKeyring.mockReturnValue({ activeKeyVersion: "test-v1", keys: {} });
    mocks.getServerEnv.mockReturnValue({ APP_BASE_URL: "https://party.example" });
  });

  it("creates the event, Owner membership and lock atomically using the internal user ID", async () => {
    const result = await createEvent(
      { googleSubject: "google-subject", idempotencyKey: key, event: eventInput },
      now,
    );

    expect(result.status).toBe(201);
    expect(result.response.event.theme).toBe("superhero");
    expect(result.response.invitationUrl).toContain("invitation-plain-token");
    expect(result.response.galleryUrl).toContain("gallery-plain-token");
    expect(mocks.insertEvent).toHaveBeenCalledWith(
      mocks.database,
      expect.objectContaining({
        ownerId,
        theme: "superhero",
        archiveAt: getEventArchiveAt(eventInput.eventDate, eventInput.timezone),
        invitationTokens: [
          {
            hash: "a".repeat(64),
            keyVersion: "test-v1",
            tokenVersion: 1,
            status: "CURRENT",
            validUntil: null,
          },
        ],
        galleryTokens: [{ hash: "b".repeat(64), keyVersion: "test-v1", tokenVersion: 1 }],
      }),
      session,
    );
    expect(mocks.insertEventMember).toHaveBeenCalledWith(
      mocks.database,
      expect.objectContaining({
        userId: ownerId,
        email: "owner@example.com",
        role: "OWNER",
        status: "ACTIVE",
      }),
      session,
    );
    expect(mocks.insertActiveEventMembership).toHaveBeenCalledWith(
      mocks.database,
      expect.objectContaining({ userId: ownerId, role: "OWNER" }),
      session,
    );
    expect(mocks.insertEventCreationIdempotencyRecord).toHaveBeenCalledWith(
      mocks.database,
      expect.objectContaining({ ownerId, rawKey: key, responseSnapshot: expect.any(Object) }),
      session,
    );
  });

  it("rejects an existing active-event lock without writing any records", async () => {
    mocks.findActiveEventMembershipsByUser.mockResolvedValue([{ eventId: new ObjectId() }]);

    await expect(
      createEvent({ googleSubject: "google-subject", idempotencyKey: key, event: eventInput }, now),
    ).rejects.toMatchObject({ code: "ACTIVE_EVENT_CONFLICT" });
    expect(mocks.insertEvent).not.toHaveBeenCalled();
    expect(mocks.insertEventMember).not.toHaveBeenCalled();
  });

  it("rejects an event whose archive deadline has already been reached", async () => {
    const archiveAt = getEventArchiveAt("2099-01-01", "Asia/Kolkata");
    await expect(
      createEvent(
        {
          googleSubject: "google-subject",
          idempotencyKey: key,
          event: { ...eventInput, eventDate: "2099-01-01" },
        },
        archiveAt,
      ),
    ).rejects.toMatchObject({ code: "EVENT_ALREADY_ARCHIVED" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("allows a past event date while its timezone-aware archive time is still ahead", async () => {
    const pastDateNow = new Date("2099-01-16T00:00:00.000Z");
    const result = await createEvent(
      { googleSubject: "google-subject", idempotencyKey: key, event: eventInput },
      pastDateNow,
    );
    expect(result.status).toBe(201);
  });

  it("returns the sanitized snapshot on replay without returning one-time links again", async () => {
    const responseSnapshot = {
      event: { id: new ObjectId().toHexString(), ...eventInput, status: "ACTIVE" },
    };
    mocks.findEventCreationIdempotencyRecord.mockResolvedValue({
      ownerId,
      requestHash: `hash:${JSON.stringify({
        childName: eventInput.childName,
        eventDate: eventInput.eventDate,
        timezone: eventInput.timezone,
        theme: eventInput.theme,
        venue: {
          name: eventInput.venue.name,
          address: eventInput.venue.address,
          contactName: undefined,
          contactPhone: undefined,
          mapsUrl: undefined,
        },
      })}`,
      responseSnapshot,
      expiresAt: new Date(now.getTime() + 1_000),
    });

    const result = await createEvent(
      { googleSubject: "google-subject", idempotencyKey: key, event: eventInput },
      now,
    );
    expect(result.replayed).toBe(true);
    expect(result.status).toBe(200);
    expect(result.response).toEqual(responseSnapshot);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("replays a valid request after its archive deadline without creating duplicate records", async () => {
    const eventDate = "2099-01-15";
    const archiveAt = getEventArchiveAt(eventDate, "Asia/Kolkata");
    const createdAt = new Date(archiveAt.getTime() - 60_000);
    const replayAt = new Date(archiveAt.getTime() + 60_000);
    const request = { ...eventInput, eventDate };
    const responseSnapshot = {
      event: {
        id: new ObjectId().toHexString(),
        childName: request.childName,
        eventDate,
        timezone: request.timezone,
        theme: request.theme,
        venue: request.venue,
        status: "ACTIVE" as const,
      },
    };
    mocks.findEventCreationIdempotencyRecord.mockResolvedValue({
      requestHash: `hash:${JSON.stringify({
        childName: request.childName,
        eventDate,
        timezone: request.timezone,
        theme: request.theme,
        venue: {
          name: request.venue.name,
          address: request.venue.address,
          contactName: undefined,
          contactPhone: undefined,
          mapsUrl: undefined,
        },
      })}`,
      responseSnapshot,
      expiresAt: new Date(createdAt.getTime() + 60 * 60 * 1000),
    });

    const result = await createEvent(
      { googleSubject: "google-subject", idempotencyKey: key, event: request },
      replayAt,
    );

    expect(replayAt.getTime()).toBeGreaterThan(archiveAt.getTime());
    expect(replayAt.getTime()).toBeLessThan(createdAt.getTime() + 24 * 60 * 60 * 1000);
    expect(result.status).toBe(200);
    expect(result.replayed).toBe(true);
    expect(result.response).toEqual(responseSnapshot);
    expect(result.response).not.toHaveProperty("invitationUrl");
    expect(result.response).not.toHaveProperty("galleryUrl");
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.insertEvent).not.toHaveBeenCalled();
    expect(mocks.insertEventMember).not.toHaveBeenCalled();
    expect(mocks.insertActiveEventMembership).not.toHaveBeenCalled();
  });

  it("verifies committed idempotent state after a duplicate-key transaction failure", async () => {
    const responseSnapshot = {
      event: {
        id: new ObjectId().toHexString(),
        childName: eventInput.childName,
        eventDate: eventInput.eventDate,
        timezone: eventInput.timezone,
        theme: eventInput.theme,
        venue: eventInput.venue,
        status: "ACTIVE" as const,
      },
    };
    mocks.findEventCreationIdempotencyRecord
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        requestHash: `hash:${JSON.stringify({
          childName: eventInput.childName,
          eventDate: eventInput.eventDate,
          timezone: eventInput.timezone,
          theme: eventInput.theme,
          venue: {
            name: eventInput.venue.name,
            address: eventInput.venue.address,
            contactName: undefined,
            contactPhone: undefined,
            mapsUrl: undefined,
          },
        })}`,
        responseSnapshot,
        expiresAt: new Date(now.getTime() + 1_000),
      });
    mocks.transaction.mockImplementation(
      async (operation: (database: unknown, transactionSession: unknown) => Promise<unknown>) => {
        await operation(mocks.database, session);
        throw { code: 11000 };
      },
    );

    const result = await createEvent(
      { googleSubject: "google-subject", idempotencyKey: key, event: eventInput },
      now,
    );
    expect(result.replayed).toBe(true);
    expect(result.response).toEqual(responseSnapshot);
  });

  it("rejects reuse of an unexpired idempotency key for different details", async () => {
    mocks.findEventCreationIdempotencyRecord.mockResolvedValue({
      requestHash: "different-request",
      responseSnapshot: { event: {} },
      expiresAt: new Date(now.getTime() + 1_000),
    });

    await expect(
      createEvent({ googleSubject: "google-subject", idempotencyKey: key, event: eventInput }, now),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("does not swallow transaction errors or pretend a partial create succeeded", async () => {
    const failure = new Error("transaction failed");
    mocks.transaction.mockRejectedValue(failure);

    await expect(
      createEvent({ googleSubject: "google-subject", idempotencyKey: key, event: eventInput }, now),
    ).rejects.toBe(failure);
  });
});
