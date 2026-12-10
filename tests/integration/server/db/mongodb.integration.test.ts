import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { ObjectId, type Db } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  findEventCreationIdempotencyRecord,
  insertEventCreationIdempotencyRecord,
} from "@/modules/events/event-creation-idempotency.repository";
import { findEventById, insertEvent } from "@/modules/events/events.repository";
import {
  findActiveEventMembershipByUser,
  findEventMemberById,
  findEventMemberByEventAndUser,
  insertActiveEventMembership,
  insertEventMember,
  updateEventMember,
} from "@/modules/memberships/memberships.repository";
import { getDatabase, withMongoTransaction } from "@/server/db/mongodb";
import {
  EVENT_TOKEN_KEY_VERSIONS_COLLECTION,
  getEventTokenKeyVersionStatus,
  registerEventTokenKeyVersion,
  revokeEventTokenKeyVersion,
  type EventTokenKeyVersionDocument,
} from "@/server/security/event-token-key-registry";
import { generateEventToken, verifyEventToken } from "@/server/security/event-tokens";
import { parseEventTokenKeyring } from "@/server/config/event-token-keyring";
import { getMongoIntegrationTestConfiguration } from "../../../../scripts/mongodb-test-configuration.mjs";

const integrationConfiguration = getMongoIntegrationTestConfiguration(process.env);
const collectionName = `transaction_probe_${randomUUID().replaceAll("-", "")}`;
const tokenKeyVersion = `it_${randomUUID().replaceAll("-", "")}`;
const integrationKeyring = parseEventTokenKeyring(
  JSON.stringify({ [tokenKeyVersion]: Buffer.alloc(32, 31).toString("base64url") }),
  tokenKeyVersion,
);
const createdEventIds: ObjectId[] = [];
const createdMemberIds: ObjectId[] = [];
const createdIdempotencyIds: ObjectId[] = [];
const createdUserIds: ObjectId[] = [];

function currentInvitationToken(hash = createHash("sha256").update(randomUUID()).digest("hex")) {
  return { hash, keyVersion: "v1", tokenVersion: 1, status: "CURRENT" as const };
}

function currentGalleryToken(hash = createHash("sha256").update(randomUUID()).digest("hex")) {
  return { hash, keyVersion: "v1", tokenVersion: 1 };
}

describe.skipIf(!integrationConfiguration.enabled)("MongoDB replica-set integration", () => {
  let database: Db;

  beforeAll(async () => {
    if (!integrationConfiguration.enabled) {
      throw new Error("MongoDB integration tests require explicit opt-in and valid test settings.");
    }

    process.env.MONGODB_URI = integrationConfiguration.uri;
    process.env.MONGODB_DB = integrationConfiguration.databaseName;
    process.env.AUTH_SECRET ??= "integration-test-secret";
    process.env.AUTH_GOOGLE_ID ??= "integration-test-google-id";
    process.env.AUTH_GOOGLE_SECRET ??= "integration-test-google-secret";
    process.env.APP_BASE_URL ??= "http://localhost:3000";
    process.env.EVENT_TOKEN_KEYRING = JSON.stringify({
      [tokenKeyVersion]: Buffer.alloc(32, 31).toString("base64url"),
    });
    process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION = tokenKeyVersion;

    database = await getDatabase();
  });

  afterAll(async () => {
    if (!database) return;
    await database.dropCollection(collectionName).catch(() => undefined);
    await database.collection("events").deleteMany({ _id: { $in: createdEventIds } });
    await database.collection("eventMembers").deleteMany({ _id: { $in: createdMemberIds } });
    await database
      .collection("eventCreationIdempotency")
      .deleteMany({ _id: { $in: createdIdempotencyIds } });
    await database
      .collection("activeEventMemberships")
      .deleteMany({ userId: { $in: createdUserIds } });
    await database
      .collection<EventTokenKeyVersionDocument>(EVENT_TOKEN_KEY_VERSIONS_COLLECTION)
      .deleteOne({ _id: tokenKeyVersion });
  });

  it("commits writes and rolls back failures through the transaction helper", async () => {
    const committed = await withMongoTransaction(async (transactionDatabase, session) => {
      await transactionDatabase
        .collection(collectionName)
        .insertOne({ marker: "committed" }, { session });
      return "committed";
    });

    expect(committed).toBe("committed");
    await expect(database.collection(collectionName).countDocuments()).resolves.toBe(1);

    await expect(
      withMongoTransaction(async (transactionDatabase, session) => {
        await transactionDatabase
          .collection(collectionName)
          .insertOne({ marker: "rolled-back" }, { session });
        throw new Error("force transaction rollback");
      }),
    ).rejects.toThrow("force transaction rollback");

    await expect(database.collection(collectionName).countDocuments()).resolves.toBe(1);
  });

  it("provisions database indexes idempotently", async () => {
    const scriptPath = resolve(process.cwd(), "scripts/ensure-mongodb-indexes.mjs");

    execFileSync(process.execPath, [scriptPath], { stdio: "pipe" });
    execFileSync(process.execPath, [scriptPath], { stdio: "pipe" });

    const activeMembershipIndexes = await database
      .collection("activeEventMemberships")
      .listIndexes()
      .toArray();
    const activeUserIndex = activeMembershipIndexes.find(
      (index) => index.name === "uq_active_event_memberships_user",
    );

    expect(activeUserIndex?.unique).toBe(true);

    const eventMemberIndexes = await database.collection("eventMembers").listIndexes().toArray();
    expect(eventMemberIndexes.map((index) => index.name)).toContain("uq_event_members_linked_user");
    expect(eventMemberIndexes.map((index) => index.name)).toContain("ix_event_members_event_email");

    const eventIndexes = await database.collection("events").listIndexes().toArray();
    expect(
      eventIndexes.find((index) => index.name === "uq_events_invitation_token_hash"),
    ).toMatchObject({
      key: { "invitationTokens.hash": 1 },
      unique: true,
      partialFilterExpression: { "invitationTokens.hash": { $type: "string" } },
    });
    expect(
      eventIndexes.find((index) => index.name === "uq_events_gallery_tokens_hash"),
    ).toMatchObject({
      key: { "galleryTokens.hash": 1 },
      unique: true,
      partialFilterExpression: { "galleryTokens.hash": { $type: "string" } },
    });

    const idempotencyIndexes = await database
      .collection("eventCreationIdempotency")
      .listIndexes()
      .toArray();
    expect(
      idempotencyIndexes.find((index) => index.name === "uq_event_creation_idempotency_owner_key")
        ?.unique,
    ).toBe(true);
    expect(
      idempotencyIndexes.find((index) => index.name === "ttl_event_creation_idempotency_expires_at")
        ?.expireAfterSeconds,
    ).toBe(0);
  });

  it("enforces invitation hash uniqueness across event documents", async () => {
    const hash = "d".repeat(64);
    const firstId = new ObjectId();
    const secondId = new ObjectId();
    const events = database.collection("events");

    await events.insertOne({ _id: firstId, invitationTokens: [{ hash }] });
    createdEventIds.push(firstId);
    await expect(
      events.insertOne({ _id: secondId, invitationTokens: [{ hash }] }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it("documents same-document multikey behavior and keeps duplicate-hash rejection in the repository", async () => {
    const repeatedHash = "e".repeat(64);
    const rawDocumentId = new ObjectId();

    // MongoDB deduplicates repeated multikey entries from the same document.
    await database.collection("events").insertOne({
      _id: rawDocumentId,
      invitationTokens: [{ hash: repeatedHash }, { hash: repeatedHash }],
    });
    createdEventIds.push(rawDocumentId);

    await expect(
      insertEvent(database, {
        ownerId: new ObjectId(),
        childName: "Duplicate Hash Child",
        eventDate: "2027-02-14",
        timezone: "Asia/Kolkata",
        theme: "DINOSAUR",
        status: "ACTIVE",
        invitationTokens: [
          currentInvitationToken(repeatedHash),
          {
            hash: repeatedHash,
            keyVersion: "v1",
            tokenVersion: 2,
            status: "PREVIOUS",
            validUntil: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        ],
        galleryTokens: [],
      }),
    ).rejects.toThrow("Invitation token hashes must be unique within an event.");
  });

  it("applies the partial invitation index only to string hashes", async () => {
    const events = database.collection("events");
    const missingHash = { marker: "missing" };
    const nonStringHash = 42;
    const malformedStringHash = "malformed-hash";

    for (const hashValue of [missingHash, nonStringHash]) {
      const firstId = new ObjectId();
      const secondId = new ObjectId();
      const token = hashValue === missingHash ? { status: "CURRENT" } : { hash: hashValue };
      await events.insertOne({ _id: firstId, invitationTokens: [token] });
      await events.insertOne({ _id: secondId, invitationTokens: [token] });
      createdEventIds.push(firstId, secondId);
    }

    const malformedFirstId = new ObjectId();
    const malformedSecondId = new ObjectId();
    await events.insertOne({
      _id: malformedFirstId,
      invitationTokens: [{ hash: malformedStringHash }],
    });
    createdEventIds.push(malformedFirstId);
    await expect(
      events.insertOne({
        _id: malformedSecondId,
        invitationTokens: [{ hash: malformedStringHash }],
      }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it("enforces gallery hash uniqueness across event documents", async () => {
    const hash = "f".repeat(64);
    const firstId = new ObjectId();
    const secondId = new ObjectId();
    const events = database.collection("events");

    await events.insertOne({ _id: firstId, galleryTokens: [{ hash }] });
    createdEventIds.push(firstId);
    await expect(
      events.insertOne({ _id: secondId, galleryTokens: [{ hash }] }),
    ).rejects.toMatchObject({
      code: 11000,
    });
  });

  it("creates and retrieves events and memberships with internal ObjectIds", async () => {
    const ownerId = new ObjectId();
    const event = await insertEvent(database, {
      ownerId,
      childName: "Integration Child",
      eventDate: "2027-02-14",
      timezone: "Asia/Kolkata",
      theme: "DINOSAUR",
      status: "ACTIVE",
      invitationTokens: [currentInvitationToken()],
      galleryTokens: [currentGalleryToken()],
      archiveAt: null,
      archivedAt: null,
      deletedAt: null,
      purgeAt: null,
    });
    createdEventIds.push(event._id);

    const member = await insertEventMember(database, {
      eventId: event._id,
      userId: ownerId,
      email: "owner@example.com",
      role: "OWNER",
      status: "ACTIVE",
      joinedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdMemberIds.push(member._id);
    createdUserIds.push(ownerId);
    await insertActiveEventMembership(database, {
      userId: ownerId,
      eventId: event._id,
      role: "OWNER",
    });

    await expect(
      insertEventMember(database, {
        eventId: event._id,
        userId: ownerId,
        email: "owner@example.com",
        role: "OWNER",
        status: "ACTIVE",
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    ).rejects.toMatchObject({ code: 11000 });

    await expect(findEventById(database, event._id.toHexString())).resolves.toMatchObject({
      _id: event._id,
      ownerId,
    });
    await expect(
      findEventMemberByEventAndUser(database, event._id, ownerId),
    ).resolves.toMatchObject({
      _id: member._id,
      status: "ACTIVE",
    });
    await expect(findActiveEventMembershipByUser(database, ownerId)).resolves.toMatchObject({
      eventId: event._id,
      role: "OWNER",
    });
  });

  it("enforces one active event membership per user with the unique MongoDB index", async () => {
    const userId = new ObjectId();
    const firstEventId = new ObjectId();
    createdUserIds.push(userId);
    await insertActiveEventMembership(database, {
      userId,
      eventId: firstEventId,
      role: "CO_ORGANIZER",
    });

    await expect(
      insertActiveEventMembership(database, {
        userId,
        eventId: new ObjectId(),
        role: "CO_ORGANIZER",
      }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it("persists removed membership history and reactivates the same record", async () => {
    const member = await insertEventMember(database, {
      eventId: new ObjectId(),
      userId: new ObjectId(),
      email: "reactivation@example.com",
      role: "CO_ORGANIZER",
      status: "REMOVED",
      invitedAt: new Date("2026-12-01T00:00:00.000Z"),
      joinedAt: new Date("2026-12-02T00:00:00.000Z"),
      removedAt: new Date("2026-12-03T00:00:00.000Z"),
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-03T00:00:00.000Z"),
    });
    createdMemberIds.push(member._id);

    await expect(
      updateEventMember(database, member._id, {
        status: "ACTIVE",
        joinedAt: new Date("2026-12-10T00:00:00.000Z"),
        removedAt: null,
      }),
    ).resolves.toBe(true);
    await expect(findEventMemberById(database, member._id)).resolves.toMatchObject({
      _id: member._id,
      userId: member.userId,
      status: "ACTIVE",
      removedAt: null,
    });
  });

  it("enforces idempotency uniqueness and stores only hashes", async () => {
    const ownerId = new ObjectId();
    const eventId = new ObjectId();
    const rawKey = randomUUID();
    const record = await insertEventCreationIdempotencyRecord(database, {
      ownerId,
      rawKey,
      canonicalRequest: '{"childName":"Integration Child"}',
      eventId,
      responseSnapshot: {
        event: {
          id: eventId.toHexString(),
          childName: "Integration Child",
          eventDate: "2027-02-14",
          timezone: "Asia/Kolkata",
          theme: "DINOSAUR",
          status: "ACTIVE",
        },
      },
      expiresAt: new Date(Date.now() + 60_000),
    });
    createdIdempotencyIds.push(record._id);
    expect(record.keyHash).not.toBe(rawKey);

    await expect(
      insertEventCreationIdempotencyRecord(database, {
        ownerId,
        rawKey,
        canonicalRequest: '{"childName":"Integration Child"}',
        eventId,
        responseSnapshot: record.responseSnapshot,
        expiresAt: new Date(Date.now() + 120_000),
      }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it("persists key-version metadata and rejects its tokens immediately after revocation", async () => {
    await expect(registerEventTokenKeyVersion(database, tokenKeyVersion)).resolves.toBe("ACTIVE");
    const token = await generateEventToken(database, integrationKeyring, {
      eventId: new ObjectId().toHexString(),
      purpose: "invitation",
      tokenVersion: 1,
    });
    const previousMetadata = {
      ...token.metadata,
      status: "PREVIOUS" as const,
      validUntil: new Date(Date.now() + 24 * 60 * 60 * 1000),
    };
    await expect(
      verifyEventToken(database, integrationKeyring, token.token, previousMetadata),
    ).resolves.toBe(true);

    await revokeEventTokenKeyVersion(database, tokenKeyVersion);
    await expect(getEventTokenKeyVersionStatus(database, tokenKeyVersion)).resolves.toBe("REVOKED");
    await expect(
      verifyEventToken(database, integrationKeyring, token.token, previousMetadata),
    ).resolves.toBe(false);
  });

  it("commits and rolls back repository writes inside transactions", async () => {
    const committedOwnerId = new ObjectId();
    const committedRawKey = randomUUID();
    const committed = await withMongoTransaction(async (transactionDatabase, session) => {
      const event = await insertEvent(
        transactionDatabase,
        {
          ownerId: committedOwnerId,
          childName: "Committed Child",
          eventDate: "2027-02-14",
          timezone: "Asia/Kolkata",
          theme: "DINOSAUR",
          status: "ACTIVE",
          invitationTokens: [currentInvitationToken()],
          galleryTokens: [currentGalleryToken()],
        },
        session,
      );
      const member = await insertEventMember(
        transactionDatabase,
        {
          eventId: event._id,
          userId: committedOwnerId,
          email: "committed@example.com",
          role: "OWNER",
          status: "ACTIVE",
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        session,
      );
      await insertActiveEventMembership(
        transactionDatabase,
        { userId: committedOwnerId, eventId: event._id, role: "OWNER" },
        session,
      );
      const idempotency = await insertEventCreationIdempotencyRecord(
        transactionDatabase,
        {
          ownerId: committedOwnerId,
          rawKey: committedRawKey,
          canonicalRequest: '{"childName":"Committed Child"}',
          eventId: event._id,
          responseSnapshot: {
            event: {
              id: event._id.toHexString(),
              childName: event.childName,
              eventDate: event.eventDate,
              timezone: event.timezone,
              theme: event.theme,
              status: "ACTIVE",
            },
          },
          expiresAt: new Date(Date.now() + 60_000),
        },
        session,
      );
      return { eventId: event._id, memberId: member._id, idempotencyId: idempotency._id };
    });
    createdEventIds.push(committed.eventId);
    createdMemberIds.push(committed.memberId);
    createdIdempotencyIds.push(committed.idempotencyId);
    createdUserIds.push(committedOwnerId);
    await expect(
      database.collection("eventMembers").countDocuments({ eventId: committed.eventId }),
    ).resolves.toBe(1);
    await expect(
      database.collection("activeEventMemberships").countDocuments({ userId: committedOwnerId }),
    ).resolves.toBe(1);
    await expect(
      findEventCreationIdempotencyRecord(database, committedOwnerId, committedRawKey),
    ).resolves.toMatchObject({ eventId: committed.eventId });

    const rolledBackOwnerId = new ObjectId();
    let rolledBackEventId: ObjectId | undefined;
    const rolledBackRawKey = randomUUID();
    await expect(
      withMongoTransaction(async (transactionDatabase, session) => {
        const event = await insertEvent(
          transactionDatabase,
          {
            ownerId: rolledBackOwnerId,
            childName: "Rolled Back Child",
            eventDate: "2027-02-14",
            timezone: "Asia/Kolkata",
            theme: "DINOSAUR",
            status: "ACTIVE",
            invitationTokens: [currentInvitationToken()],
            galleryTokens: [currentGalleryToken()],
          },
          session,
        );
        rolledBackEventId = event._id;
        await insertEventMember(
          transactionDatabase,
          {
            eventId: event._id,
            userId: rolledBackOwnerId,
            email: "rollback@example.com",
            role: "OWNER",
            status: "ACTIVE",
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          session,
        );
        await insertActiveEventMembership(
          transactionDatabase,
          { userId: rolledBackOwnerId, eventId: event._id, role: "OWNER" },
          session,
        );
        await insertEventCreationIdempotencyRecord(
          transactionDatabase,
          {
            ownerId: rolledBackOwnerId,
            rawKey: rolledBackRawKey,
            canonicalRequest: '{"childName":"Rolled Back Child"}',
            eventId: event._id,
            responseSnapshot: {
              event: {
                id: event._id.toHexString(),
                childName: event.childName,
                eventDate: event.eventDate,
                timezone: event.timezone,
                theme: event.theme,
                status: "ACTIVE",
              },
            },
            expiresAt: new Date(Date.now() + 60_000),
          },
          session,
        );
        throw new Error("force repository transaction rollback");
      }),
    ).rejects.toThrow("force repository transaction rollback");
    if (!rolledBackEventId) throw new Error("Rollback event ID was not assigned.");
    await expect(
      database.collection("events").findOne({ _id: rolledBackEventId }),
    ).resolves.toBeNull();
    await expect(
      database.collection("eventMembers").countDocuments({ eventId: rolledBackEventId }),
    ).resolves.toBe(0);
    await expect(
      database.collection("activeEventMemberships").countDocuments({ userId: rolledBackOwnerId }),
    ).resolves.toBe(0);
    await expect(
      findEventCreationIdempotencyRecord(database, rolledBackOwnerId, rolledBackRawKey),
    ).resolves.toBeNull();
  });
});
