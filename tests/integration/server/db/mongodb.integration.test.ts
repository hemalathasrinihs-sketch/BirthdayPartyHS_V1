import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { ObjectId, type Db } from "mongodb";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as memberships from "@/modules/memberships/memberships.repository";
import {
  EVENT_CREATION_IDEMPOTENCY_RETENTION_MS,
  findEventCreationIdempotencyRecord,
  insertEventCreationIdempotencyRecord,
} from "@/modules/events/event-creation-idempotency.repository";
import { findEventById, insertEvent } from "@/modules/events/events.repository";
import { getOrganizerDashboard } from "@/modules/events/dashboard.service";
import {
  getEventDetails,
  patchEvent,
  archiveEventIfDue,
  createEvent,
  deleteEvent,
  restoreEvent,
  rotateGalleryLink,
  rotateInvitationLink,
  verifyGalleryToken,
  verifyInvitationToken,
} from "@/modules/events/events.service";
import {
  acceptCoOrganizerInvitation,
  inviteCoOrganizer,
  removeCoOrganizer,
} from "@/modules/memberships/memberships.service";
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
import { addCalendarDays, getEventArchiveAt, getLocalDate } from "@/server/time/event-lifecycle";

const integrationConfiguration = getMongoIntegrationTestConfiguration(process.env);
const collectionName = `transaction_probe_${randomUUID().replaceAll("-", "")}`;
const tokenKeyVersion = `it_${randomUUID().replaceAll("-", "")}`;
const rotationTokenKeyVersion = `rotation_${randomUUID().replaceAll("-", "")}`;
const integrationKeyring = parseEventTokenKeyring(
  JSON.stringify({
    [tokenKeyVersion]: Buffer.alloc(32, 31).toString("base64url"),
    [rotationTokenKeyVersion]: Buffer.alloc(32, 32).toString("base64url"),
  }),
  tokenKeyVersion,
);
const createdEventIds: ObjectId[] = [];
const createdMemberIds: ObjectId[] = [];
const createdIdempotencyIds: ObjectId[] = [];
const createdUserIds: ObjectId[] = [];
let database: Db;

function currentInvitationToken(hash = createHash("sha256").update(randomUUID()).digest("hex")) {
  return { hash, keyVersion: "v1", tokenVersion: 1, status: "CURRENT" as const };
}

function currentGalleryToken(hash = createHash("sha256").update(randomUUID()).digest("hex")) {
  return { hash, keyVersion: "v1", tokenVersion: 1 };
}

async function createOrganizer(label: string, now = new Date()) {
  const id = new ObjectId();
  const subject = `${label}_${randomUUID()}`;
  const email = `${label}_${randomUUID()}@example.com`;
  createdUserIds.push(id);
  await database.collection("users").insertOne({
    _id: id,
    googleSubject: subject,
    email,
    displayName: label,
    profileImage: null,
    createdAt: now,
    updatedAt: now,
  });
  return { id, subject, email };
}

async function createLifecycleEvent(
  owner: { id: ObjectId; email: string },
  options: {
    status?: "ACTIVE" | "ARCHIVED";
    archiveAt: Date;
    coOrganizer?: { id: ObjectId; email: string };
    now?: Date;
  },
) {
  const now = options.now ?? new Date();
  const status = options.status ?? "ACTIVE";
  const event = await insertEvent(database, {
    ownerId: owner.id,
    childName: "Lifecycle Integration",
    eventDate: "2027-01-15",
    timezone: "Asia/Kolkata",
    theme: "DINOSAUR",
    status,
    invitationTokens: [currentInvitationToken()],
    galleryTokens: [currentGalleryToken()],
    archiveAt: options.archiveAt,
    archivedAt: status === "ARCHIVED" ? now : null,
  });
  createdEventIds.push(event._id);
  const ownerMember = await insertEventMember(database, {
    eventId: event._id,
    userId: owner.id,
    email: owner.email,
    role: "OWNER",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  });
  createdMemberIds.push(ownerMember._id);
  if (status === "ACTIVE") {
    await insertActiveEventMembership(database, {
      userId: owner.id,
      eventId: event._id,
      role: "OWNER",
      createdAt: now,
    });
  }
  if (options.coOrganizer) {
    const coMember = await insertEventMember(database, {
      eventId: event._id,
      userId: options.coOrganizer.id,
      email: options.coOrganizer.email,
      role: "CO_ORGANIZER",
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    });
    createdMemberIds.push(coMember._id);
    if (status === "ACTIVE") {
      await insertActiveEventMembership(database, {
        userId: options.coOrganizer.id,
        eventId: event._id,
        role: "CO_ORGANIZER",
        createdAt: now,
      });
    }
  }
  return event;
}

describe.skipIf(!integrationConfiguration.enabled)("MongoDB replica-set integration", () => {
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
      [rotationTokenKeyVersion]: Buffer.alloc(32, 32).toString("base64url"),
    });
    process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION = tokenKeyVersion;

    database = await getDatabase();
    for (const requiredCollection of [collectionName, EVENT_TOKEN_KEY_VERSIONS_COLLECTION]) {
      try {
        await database.createCollection(requiredCollection);
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === 48)) {
          throw error;
        }
      }
    }
    const scriptPath = resolve(process.cwd(), "scripts/ensure-mongodb-indexes.mjs");
    execFileSync(process.execPath, [scriptPath], { stdio: "pipe" });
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
    await database.collection("users").deleteMany({ _id: { $in: createdUserIds } });
    await database
      .collection<EventTokenKeyVersionDocument>(EVENT_TOKEN_KEY_VERSIONS_COLLECTION)
      .deleteOne({ _id: tokenKeyVersion });
    await database
      .collection<EventTokenKeyVersionDocument>(EVENT_TOKEN_KEY_VERSIONS_COLLECTION)
      .deleteOne({ _id: rotationTokenKeyVersion });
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
    const eventMembershipIndex = activeMembershipIndexes.find(
      (index) => index.name === "ix_active_event_memberships_event",
    );
    expect(eventMembershipIndex?.key).toEqual({ eventId: 1 });
    expect(eventMembershipIndex?.unique).not.toBe(true);

    const eventMemberIndexes = await database.collection("eventMembers").listIndexes().toArray();
    expect(eventMemberIndexes.map((index) => index.name)).toContain("uq_event_members_linked_user");
    expect(eventMemberIndexes.map((index) => index.name)).toContain("uq_event_members_event_email");
    expect(eventMemberIndexes.map((index) => index.name)).toContain(
      "ix_event_members_email_status",
    );
    expect(
      eventMemberIndexes.find((index) => index.name === "uq_event_members_event_email"),
    ).toMatchObject({
      key: { eventId: 1, email: 1 },
      unique: true,
      partialFilterExpression: { email: { $type: "string" } },
    });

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

  it("enforces one membership email per event with the partial unique index", async () => {
    const membershipEventId = new ObjectId();
    const firstId = new ObjectId();
    const secondId = new ObjectId();
    const members = database.collection("eventMembers");
    await members.insertOne({
      _id: firstId,
      eventId: membershipEventId,
      email: "invitee@example.com",
    });
    createdMemberIds.push(firstId);
    await expect(
      members.insertOne({
        _id: secondId,
        eventId: membershipEventId,
        email: "invitee@example.com",
      }),
    ).rejects.toMatchObject({ code: 11000 });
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

  it("preserves a removed membership record for reinvitation", async () => {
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

  it("handles invitation acceptance races, removal locks, and reinvitation transactionally", async () => {
    const ownerId = new ObjectId();
    const firstInviteeId = new ObjectId();
    const secondInviteeId = new ObjectId();
    const ownerSubject = `owner_${randomUUID()}`;
    const firstSubject = `invitee_a_${randomUUID()}`;
    const secondSubject = `invitee_b_${randomUUID()}`;
    const now = new Date();
    createdUserIds.push(ownerId, firstInviteeId, secondInviteeId);
    await database.collection("users").insertMany([
      {
        _id: ownerId,
        googleSubject: ownerSubject,
        email: "membership-owner@example.com",
        displayName: "Owner",
        profileImage: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: firstInviteeId,
        googleSubject: firstSubject,
        email: "membership-invitee@example.com",
        displayName: "Invitee A",
        profileImage: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        _id: secondInviteeId,
        googleSubject: secondSubject,
        email: "membership-invitee@example.com",
        displayName: "Invitee B",
        profileImage: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    const event = await insertEvent(database, {
      ownerId,
      childName: "Membership Integration",
      eventDate: "2027-02-14",
      timezone: "Asia/Kolkata",
      theme: "DINOSAUR",
      status: "ACTIVE",
      invitationTokens: [currentInvitationToken()],
      galleryTokens: [currentGalleryToken()],
      archiveAt: new Date(now.getTime() + 86_400_000),
    });
    createdEventIds.push(event._id);
    const ownerMember = await insertEventMember(database, {
      eventId: event._id,
      userId: ownerId,
      email: "membership-owner@example.com",
      role: "OWNER",
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    });
    createdMemberIds.push(ownerMember._id);
    await insertActiveEventMembership(database, {
      userId: ownerId,
      eventId: event._id,
      role: "OWNER",
    });

    const invitation = await inviteCoOrganizer({
      eventId: event._id.toHexString(),
      googleSubject: ownerSubject,
      email: " MEMBERSHIP-INVITEE@example.com ",
    });
    createdMemberIds.push(invitation._id);
    expect(invitation).toMatchObject({
      userId: null,
      status: "PENDING",
      email: "membership-invitee@example.com",
    });

    const competing = await Promise.allSettled([
      acceptCoOrganizerInvitation({
        eventId: event._id.toHexString(),
        googleSubject: firstSubject,
      }),
      acceptCoOrganizerInvitation({
        eventId: event._id.toHexString(),
        googleSubject: secondSubject,
      }),
    ]);
    expect(competing.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(competing.filter((result) => result.status === "rejected")).toHaveLength(1);
    const accepted = competing.find((result) => result.status === "fulfilled");
    if (!accepted || accepted.status !== "fulfilled")
      throw new Error("No invitee accepted the invitation.");
    const acceptedUserId = accepted.value.userId;
    if (!(acceptedUserId instanceof ObjectId))
      throw new Error("Accepted membership has no internal user ID.");
    const acceptedSubject = acceptedUserId.equals(firstInviteeId) ? firstSubject : secondSubject;

    await expect(
      acceptCoOrganizerInvitation({
        eventId: event._id.toHexString(),
        googleSubject: acceptedSubject,
      }),
    ).resolves.toMatchObject({ status: "ACTIVE", userId: acceptedUserId });
    await removeCoOrganizer({
      eventId: event._id.toHexString(),
      googleSubject: ownerSubject,
      membershipId: invitation._id.toHexString(),
    });
    await expect(findEventMemberById(database, invitation._id)).resolves.toMatchObject({
      status: "REMOVED",
      userId: acceptedUserId,
    });
    await expect(findActiveEventMembershipByUser(database, acceptedUserId)).resolves.toBeNull();

    const reinvited = await inviteCoOrganizer({
      eventId: event._id.toHexString(),
      googleSubject: ownerSubject,
      email: "membership-invitee@example.com",
    });
    expect(reinvited._id).toEqual(invitation._id);
    expect(reinvited).toMatchObject({
      userId: null,
      status: "PENDING",
      joinedAt: null,
      removedAt: null,
    });

    const sameUserResults = await Promise.all([
      acceptCoOrganizerInvitation({
        eventId: event._id.toHexString(),
        googleSubject: acceptedSubject,
      }),
      acceptCoOrganizerInvitation({
        eventId: event._id.toHexString(),
        googleSubject: acceptedSubject,
      }),
    ]);
    expect(sameUserResults).toHaveLength(2);
    await database
      .collection("activeEventMemberships")
      .deleteOne({ userId: acceptedUserId, eventId: event._id });
    await expect(
      removeCoOrganizer({
        eventId: event._id.toHexString(),
        googleSubject: ownerSubject,
        membershipId: invitation._id.toHexString(),
      }),
    ).rejects.toMatchObject({ code: "MEMBERSHIP_INVARIANT" });
    await expect(findEventMemberById(database, invitation._id)).resolves.toMatchObject({
      status: "ACTIVE",
      userId: acceptedUserId,
    });
    await insertActiveEventMembership(database, {
      userId: acceptedUserId,
      eventId: event._id,
      role: "CO_ORGANIZER",
    });
    await database
      .collection("activeEventMemberships")
      .updateOne({ userId: acceptedUserId, eventId: event._id }, { $set: { role: "OWNER" } });
    await expect(
      removeCoOrganizer({
        eventId: event._id.toHexString(),
        googleSubject: ownerSubject,
        membershipId: invitation._id.toHexString(),
      }),
    ).rejects.toMatchObject({ code: "MEMBERSHIP_INVARIANT" });
    await expect(findEventMemberById(database, invitation._id)).resolves.toMatchObject({
      status: "ACTIVE",
      userId: acceptedUserId,
    });
    await expect(findActiveEventMembershipByUser(database, acceptedUserId)).resolves.toMatchObject({
      eventId: event._id,
      role: "OWNER",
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
          theme: "superhero",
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

  it("creates an event, Owner membership, active lock and hashed-token records atomically", async () => {
    await registerEventTokenKeyVersion(database, tokenKeyVersion);
    const owner = await createOrganizer("event-create-owner");
    const now = new Date();
    const eventDate = addCalendarDays(getLocalDate(now, "Asia/Kolkata"), 10);
    const result = await createEvent(
      {
        googleSubject: owner.subject,
        idempotencyKey: randomUUID(),
        event: {
          childName: "Creation Integration",
          eventDate,
          timezone: "Asia/Kolkata",
          theme: "jungle_safari",
          venue: { name: "Community Hall", address: "Coimbatore" },
        },
      },
      now,
    );

    expect(result.status).toBe(201);
    expect(result.response.event.theme).toBe("jungle_safari");
    expect(result.response.invitationUrl).toContain("/api/v1/public/invitations/");
    expect(result.response.galleryUrl).toContain("/api/v1/public/galleries/");
    const event = await findEventById(database, result.response.event.id);
    expect(event?.ownerId).toEqual(owner.id);
    expect(event?.archiveAt?.getTime()).toBeGreaterThan(now.getTime());
    expect(event?.invitationTokens[0]).not.toHaveProperty("token");
    expect(event?.galleryTokens[0]).not.toHaveProperty("token");
    createdEventIds.push(event!._id);

    const membership = await findEventMemberByEventAndUser(database, event!._id, owner.id);
    expect(membership).toMatchObject({ role: "OWNER", status: "ACTIVE", email: owner.email });
    createdMemberIds.push(membership!._id);
    const idempotencyRecord = await database
      .collection<{ _id: ObjectId }>("eventCreationIdempotency")
      .findOne({ ownerId: owner.id });
    createdIdempotencyIds.push(idempotencyRecord!._id);
    await expect(findActiveEventMembershipByUser(database, owner.id)).resolves.toMatchObject({
      eventId: event!._id,
      role: "OWNER",
    });
  });

  it("replays a same-key event request without creating duplicate records or returning tokens again", async () => {
    await registerEventTokenKeyVersion(database, tokenKeyVersion);
    const owner = await createOrganizer("event-create-replay");
    const now = new Date();
    const eventDate = addCalendarDays(getLocalDate(now, "Asia/Kolkata"), 10);
    const request = {
      childName: "Idempotent Creation",
      eventDate,
      timezone: "Asia/Kolkata",
      theme: "princess",
    };
    const idempotencyKey = randomUUID();
    const first = await createEvent(
      { googleSubject: owner.subject, idempotencyKey, event: request },
      now,
    );
    const replay = await createEvent(
      { googleSubject: owner.subject, idempotencyKey, event: request },
      now,
    );
    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(replay.replayed).toBe(true);
    expect(replay.response).not.toHaveProperty("invitationUrl");
    expect(replay.response).not.toHaveProperty("galleryUrl");

    const event = await findEventById(database, first.response.event.id);
    expect(event).not.toBeNull();
    createdEventIds.push(event!._id);
    const membership = await findEventMemberByEventAndUser(database, event!._id, owner.id);
    createdMemberIds.push(membership!._id);
    const idempotencyRecord = await database
      .collection<{ _id: ObjectId }>("eventCreationIdempotency")
      .findOne({ ownerId: owner.id });
    createdIdempotencyIds.push(idempotencyRecord!._id);
    await expect(database.collection("events").countDocuments({ ownerId: owner.id })).resolves.toBe(
      1,
    );
    await expect(
      database.collection("eventMembers").countDocuments({ eventId: event!._id }),
    ).resolves.toBe(1);
    await expect(
      database.collection("eventCreationIdempotency").countDocuments({ ownerId: owner.id }),
    ).resolves.toBe(1);
  });

  it("replays a same-key request after archiveAt when its 24-hour idempotency record is valid", async () => {
    await registerEventTokenKeyVersion(database, tokenKeyVersion);
    const archiveAt = getEventArchiveAt("2099-01-15", "Asia/Kolkata");
    const createdAt = new Date(archiveAt.getTime() - 60_000);
    const replayAt = new Date(archiveAt.getTime() + 60_000);
    const owner = await createOrganizer("event-create-archive-replay", createdAt);
    const idempotencyKey = randomUUID();
    const request = {
      childName: "Archive Deadline Replay",
      eventDate: "2099-01-15",
      timezone: "Asia/Kolkata",
      theme: "princess",
    };
    const created = await createEvent(
      { googleSubject: owner.subject, idempotencyKey, event: request },
      createdAt,
    );
    expect(created.status).toBe(201);
    const eventId = new ObjectId(created.response.event.id);
    createdEventIds.push(eventId);
    const membership = await findEventMemberByEventAndUser(database, eventId, owner.id);
    expect(membership).not.toBeNull();
    createdMemberIds.push(membership!._id);
    const idempotencyRecord = await findEventCreationIdempotencyRecord(
      database,
      owner.id,
      idempotencyKey,
    );
    expect(idempotencyRecord).not.toBeNull();
    createdIdempotencyIds.push(idempotencyRecord!._id);
    expect(idempotencyRecord!.expiresAt.getTime()).toBeGreaterThan(replayAt.getTime());
    expect(replayAt.getTime()).toBeGreaterThan(archiveAt.getTime());

    const replay = await createEvent(
      { googleSubject: owner.subject, idempotencyKey, event: request },
      replayAt,
    );

    expect(replay.status).toBe(200);
    expect(replay.replayed).toBe(true);
    expect(replay.response.event).toEqual(created.response.event);
    expect(replay.response).not.toHaveProperty("invitationUrl");
    expect(replay.response).not.toHaveProperty("galleryUrl");
    await expect(database.collection("events").countDocuments({ ownerId: owner.id })).resolves.toBe(
      1,
    );
    await expect(
      database.collection("eventMembers").countDocuments({ eventId, userId: owner.id }),
    ).resolves.toBe(1);
    await expect(
      database.collection("activeEventMemberships").countDocuments({ userId: owner.id }),
    ).resolves.toBe(1);
    await expect(
      database.collection("eventCreationIdempotency").countDocuments({ ownerId: owner.id }),
    ).resolves.toBe(1);
  });

  it("resolves concurrent identical requests with the same idempotency key to one event", async () => {
    await registerEventTokenKeyVersion(database, tokenKeyVersion);
    const owner = await createOrganizer("event-create-same-key-race");
    const now = new Date();
    const eventDate = addCalendarDays(getLocalDate(now, "Asia/Kolkata"), 10);
    const idempotencyKey = randomUUID();
    const request = {
      childName: "Concurrent Idempotent Party",
      eventDate,
      timezone: "Asia/Kolkata",
      theme: "superhero",
    };

    const results = await Promise.all([
      createEvent({ googleSubject: owner.subject, idempotencyKey, event: request }, now),
      createEvent({ googleSubject: owner.subject, idempotencyKey, event: request }, now),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    expect(results[0].response.event.id).toBe(results[1].response.event.id);
    expect(results.filter((result) => result.replayed)).toHaveLength(1);
    const replay = results.find((result) => result.replayed)!;
    expect(replay.response).not.toHaveProperty("invitationUrl");
    expect(replay.response).not.toHaveProperty("galleryUrl");

    const eventId = new ObjectId(results[0].response.event.id);
    createdEventIds.push(eventId);
    const membership = await findEventMemberByEventAndUser(database, eventId, owner.id);
    expect(membership).toMatchObject({ role: "OWNER", status: "ACTIVE" });
    createdMemberIds.push(membership!._id);
    const idempotencyRecord = await database
      .collection<{ _id: ObjectId }>("eventCreationIdempotency")
      .findOne({ ownerId: owner.id });
    expect(idempotencyRecord).not.toBeNull();
    createdIdempotencyIds.push(idempotencyRecord!._id);

    await expect(database.collection("events").countDocuments({ ownerId: owner.id })).resolves.toBe(
      1,
    );
    await expect(database.collection("eventMembers").countDocuments({ eventId })).resolves.toBe(1);
    await expect(
      database.collection("activeEventMemberships").countDocuments({ userId: owner.id }),
    ).resolves.toBe(1);
    await expect(
      database.collection("eventCreationIdempotency").countDocuments({ ownerId: owner.id }),
    ).resolves.toBe(1);
  });

  it("replaces an expired but physically present idempotency record without waiting for TTL cleanup", async () => {
    await registerEventTokenKeyVersion(database, tokenKeyVersion);
    const owner = await createOrganizer("event-create-expired-key");
    const createdAt = new Date();
    const eventDate = addCalendarDays(getLocalDate(createdAt, "Asia/Kolkata"), 10);
    const idempotencyKey = randomUUID();
    const request = {
      childName: "Reused Idempotency Key Party",
      eventDate,
      timezone: "Asia/Kolkata",
      theme: "princess",
    };
    const original = await createEvent(
      { googleSubject: owner.subject, idempotencyKey, event: request },
      createdAt,
    );
    const originalEventId = new ObjectId(original.response.event.id);
    createdEventIds.push(originalEventId);
    const originalMembership = await findEventMemberByEventAndUser(
      database,
      originalEventId,
      owner.id,
    );
    createdMemberIds.push(originalMembership!._id);
    const originalRecord = await findEventCreationIdempotencyRecord(
      database,
      owner.id,
      idempotencyKey,
    );
    expect(originalRecord).not.toBeNull();
    createdIdempotencyIds.push(originalRecord!._id);

    const reuseAt = new Date(createdAt.getTime() + EVENT_CREATION_IDEMPOTENCY_RETENTION_MS + 1);
    await deleteEvent(
      { eventId: originalEventId.toHexString(), googleSubject: owner.subject },
      reuseAt,
    );
    await database
      .collection("eventCreationIdempotency")
      .updateOne(
        { _id: originalRecord!._id },
        { $set: { expiresAt: new Date(reuseAt.getTime() - 1) } },
      );
    const stillPresent = await findEventCreationIdempotencyRecord(
      database,
      owner.id,
      idempotencyKey,
    );
    expect(stillPresent?._id).toEqual(originalRecord!._id);
    expect(stillPresent!.expiresAt.getTime()).toBeLessThanOrEqual(reuseAt.getTime());

    const replacement = await createEvent(
      { googleSubject: owner.subject, idempotencyKey, event: request },
      reuseAt,
    );
    expect(replacement.status).toBe(201);
    expect(replacement.replayed).toBe(false);
    expect(replacement.response.event.id).not.toBe(original.response.event.id);
    const replacementEventId = new ObjectId(replacement.response.event.id);
    createdEventIds.push(replacementEventId);
    const replacementMembership = await findEventMemberByEventAndUser(
      database,
      replacementEventId,
      owner.id,
    );
    expect(replacementMembership).toMatchObject({ role: "OWNER", status: "ACTIVE" });
    createdMemberIds.push(replacementMembership!._id);

    const currentRecord = await findEventCreationIdempotencyRecord(
      database,
      owner.id,
      idempotencyKey,
    );
    expect(currentRecord).not.toBeNull();
    expect(currentRecord!._id).not.toEqual(originalRecord!._id);
    expect(currentRecord!.eventId).toEqual(replacementEventId);
    createdIdempotencyIds.push(currentRecord!._id);
    await expect(
      database.collection("eventCreationIdempotency").countDocuments({
        ownerId: owner.id,
        keyHash: currentRecord!.keyHash,
      }),
    ).resolves.toBe(1);
    await expect(
      database.collection("activeEventMemberships").countDocuments({ userId: owner.id }),
    ).resolves.toBe(1);
    await expect(
      database.collection("eventMembers").countDocuments({
        eventId: replacementEventId,
        userId: owner.id,
        status: "ACTIVE",
      }),
    ).resolves.toBe(1);
  });

  it("rolls back a losing concurrent active-event creation without partial event or membership records", async () => {
    await registerEventTokenKeyVersion(database, tokenKeyVersion);
    const owner = await createOrganizer("event-create-race");
    const now = new Date();
    const eventDate = addCalendarDays(getLocalDate(now, "Asia/Kolkata"), 10);
    const request = (childName: string) => ({
      googleSubject: owner.subject,
      idempotencyKey: randomUUID(),
      event: { childName, eventDate, timezone: "Asia/Kolkata", theme: "space_adventure" },
    });

    const results = await Promise.allSettled([
      createEvent(request("Concurrent Party A"), now),
      createEvent(request("Concurrent Party B"), now),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({
      status: "rejected",
      reason: { code: "ACTIVE_EVENT_CONFLICT" },
    });
    await expect(database.collection("events").countDocuments({ ownerId: owner.id })).resolves.toBe(
      1,
    );
    await expect(
      database.collection("eventMembers").countDocuments({ userId: owner.id }),
    ).resolves.toBe(1);
    await expect(
      database.collection("activeEventMemberships").countDocuments({ userId: owner.id }),
    ).resolves.toBe(1);
    await expect(
      database.collection("eventCreationIdempotency").countDocuments({ ownerId: owner.id }),
    ).resolves.toBe(1);

    const created = await database
      .collection<{ _id: ObjectId }>("events")
      .findOne({ ownerId: owner.id });
    if (created) createdEventIds.push(created._id);
    const member = await database
      .collection<{ _id: ObjectId }>("eventMembers")
      .findOne({ userId: owner.id });
    if (member) createdMemberIds.push(member._id);
    const idempotencyRecord = await database
      .collection<{ _id: ObjectId }>("eventCreationIdempotency")
      .findOne({ ownerId: owner.id });
    if (idempotencyRecord) createdIdempotencyIds.push(idempotencyRecord._id);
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

  it("archives at the inclusive deadline and releases every organizer lock idempotently", async () => {
    const now = new Date(Date.now() + 10_000);
    const owner = await createOrganizer("archive_owner", now);
    const coOrganizer = await createOrganizer("archive_co", now);
    const event = await createLifecycleEvent(owner, { archiveAt: now, coOrganizer, now });
    await expect(
      archiveEventIfDue(event._id.toHexString(), new Date(now.getTime() - 1)),
    ).resolves.toBe(false);
    await expect(archiveEventIfDue(event._id.toHexString(), now)).resolves.toBe(true);
    await expect(findEventById(database, event._id.toHexString())).resolves.toMatchObject({
      status: "ARCHIVED",
      archivedAt: now,
    });
    await expect(
      database.collection("activeEventMemberships").countDocuments({ eventId: event._id }),
    ).resolves.toBe(0);
    await expect(archiveEventIfDue(event._id.toHexString(), now)).resolves.toBe(false);
  });

  it.each(["removal", "archival", "deletion", "venue"] as const)(
    "rechecks an overlapping edit after concurrent %s",
    async (operation) => {
      const now = new Date("2027-01-20T00:00:00Z");
      const archiveAt = new Date("2027-01-21T18:30:00Z");
      const owner = await createOrganizer("race_owner", now);
      const coOrganizer = await createOrganizer("race_co", now);
      const event = await createLifecycleEvent(owner, { now, coOrganizer, archiveAt });
      const eventId = event._id.toHexString();
      const input = { eventId, googleSubject: owner.subject };
      const member = await findEventMemberByEventAndUser(database, event._id, coOrganizer.id);
      const edit = () =>
        patchEvent(
          { eventId, googleSubject: coOrganizer.subject, patch: { venue: { name: "Garden" } } },
          now,
        );
      // Commit the competing transaction after authorization and before the edit's first write.
      // Only intercept the first attempt. MongoDB retries use the real repository throughout.
      const write = memberships.updateEventMember;
      const spy = vi
        .spyOn(memberships, "updateEventMember")
        .mockImplementationOnce(async (...args) => {
          if (operation === "removal")
            await removeCoOrganizer({ ...input, membershipId: member!._id.toHexString() }, now);
          if (operation === "archival")
            expect(await archiveEventIfDue(eventId, archiveAt)).toBe(true);
          if (operation === "deletion") await deleteEvent(input, now);
          if (operation === "venue")
            await patchEvent({ ...input, patch: { venue: { address: "Lake Road\nGate 2" } } }, now);
          return write(...args);
        });
      try {
        if (operation === "venue") {
          await edit();
          expect((await findEventById(database, eventId))?.venue).toEqual({
            venueName: "Garden",
            address: "Lake Road\nGate 2",
          });
        } else {
          const code = operation === "archival" ? "EVENT_NOT_ACTIVE" : "EVENT_NOT_FOUND";
          await expect(edit()).rejects.toMatchObject({ code });
          await expect(edit()).rejects.toMatchObject({ code });
          const stored = await findEventById(database, eventId);
          expect(stored?.venue).toBeUndefined();
          expect(stored?.status).toBe(
            operation === "archival" ? "ARCHIVED" : operation === "deletion" ? "DELETED" : "ACTIVE",
          );
        }
        expect(spy).toHaveBeenCalled();
        expect(
          await database
            .collection("activeEventMemberships")
            .countDocuments({ eventId: event._id }),
        ).toBe(operation === "venue" ? 2 : operation === "removal" ? 1 : 0);
      } finally {
        spy.mockRestore();
      }
    },
  );

  it.each([
    [{ eventDate: "2027-01-16" }, "2027-01-22T18:30:00Z"],
    [{ timezone: "America/New_York" }, "2027-01-22T05:00:00Z"],
  ] as const)("recalculates archiveAt for a single change %o", async (patch, expected) => {
    const now = new Date("2027-01-21T12:00:00Z");
    const owner = await createOrganizer("single_edit", now);
    const event = await createLifecycleEvent(owner, {
      now,
      archiveAt: new Date("2027-01-21T18:30:00Z"),
    });
    const input = { eventId: event._id.toHexString(), googleSubject: owner.subject };
    const before = await findEventById(database, input.eventId);
    const invalid =
      "eventDate" in patch ? { eventDate: "2027-01-14" } : { timezone: "Pacific/Auckland" };
    await expect(patchEvent({ ...input, patch: invalid }, now)).rejects.toMatchObject({
      code: "EVENT_ALREADY_ARCHIVED",
    });
    expect(await findEventById(database, input.eventId)).toEqual(before);
    await patchEvent({ ...input, patch }, now);
    expect(await findEventById(database, input.eventId)).toMatchObject({
      eventDate: event.eventDate,
      timezone: event.timezone,
      ...patch,
      archiveAt: new Date(expected),
    });
  });

  it("keeps rejected edits atomic and reflects saved changes in details and dashboard", async () => {
    const now = new Date("2027-01-20T00:00:00Z");
    const owner = await createOrganizer("edit_owner", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date("2027-01-21T18:30:00Z"),
      now,
    });
    const input = { eventId: event._id.toHexString(), googleSubject: owner.subject };
    const before = await findEventById(database, input.eventId);
    for (const eventDate of ["2027-01-12", "2027-01-13"]) {
      await expect(
        patchEvent({ ...input, patch: { childName: "Rejected", eventDate, timezone: "UTC" } }, now),
      ).rejects.toMatchObject({ code: "EVENT_ALREADY_ARCHIVED" });
      expect(await findEventById(database, input.eventId)).toEqual(before);
      expect(
        await database.collection("activeEventMemberships").countDocuments({ eventId: event._id }),
      ).toBe(1);
    }
    const patch = {
      childName: "Saved",
      eventDate: "2027-01-14",
      timezone: "UTC",
      theme: "superhero",
    };
    await patchEvent({ ...input, patch }, now);
    expect((await findEventById(database, input.eventId))?.archiveAt).toEqual(
      new Date("2027-01-21T00:00:00Z"),
    );
    expect(await getEventDetails(input, now)).toMatchObject(patch);
    expect((await getOrganizerDashboard(owner.subject, now)).activeEvents[0]).toMatchObject(patch);
  });
  it("soft-deletes active events, releases locks, and keeps deletion retries idempotent", async () => {
    const now = new Date();
    const owner = await createOrganizer("delete_owner", now);
    const coOrganizer = await createOrganizer("delete_co", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60_000),
      coOrganizer,
      now,
    });
    const deleted = await deleteEvent(
      { eventId: event._id.toHexString(), googleSubject: owner.subject },
      now,
    );
    expect(deleted.status).toBe("DELETED");
    expect(deleted.purgeAt?.getTime()).toBe(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    await expect(
      database.collection("activeEventMemberships").countDocuments({ eventId: event._id }),
    ).resolves.toBe(0);
    await expect(
      database.collection("eventMembers").countDocuments({ eventId: event._id, status: "ACTIVE" }),
    ).resolves.toBe(2);
    const repeated = await deleteEvent(
      { eventId: event._id.toHexString(), googleSubject: owner.subject },
      new Date(now.getTime() + 1_000),
    );
    expect(repeated.deletedAt).toEqual(deleted.deletedAt);
    expect(repeated.purgeAt).toEqual(deleted.purgeAt);
  });

  it("denies co-organizer deletion and rolls back when required active locks are missing", async () => {
    const now = new Date();
    const owner = await createOrganizer("protected_delete_owner", now);
    const coOrganizer = await createOrganizer("protected_delete_co", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60_000),
      coOrganizer,
      now,
    });
    await expect(
      deleteEvent({ eventId: event._id.toHexString(), googleSubject: coOrganizer.subject }, now),
    ).rejects.toMatchObject({ code: "EVENT_NOT_FOUND" });
    await database.collection("activeEventMemberships").deleteOne({ userId: owner.id });
    await expect(
      deleteEvent({ eventId: event._id.toHexString(), googleSubject: owner.subject }, now),
    ).rejects.toMatchObject({ code: "ACTIVE_MEMBERSHIP_INVARIANT" });
    await expect(findEventById(database, event._id.toHexString())).resolves.toMatchObject({
      status: "ACTIVE",
    });
    await expect(findActiveEventMembershipByUser(database, coOrganizer.id)).resolves.toMatchObject({
      eventId: event._id,
    });
  });

  it("soft-deletes archived events without acquiring or retaining locks", async () => {
    const now = new Date();
    const owner = await createOrganizer("archived_delete_owner", now);
    const event = await createLifecycleEvent(owner, {
      status: "ARCHIVED",
      archiveAt: new Date(now.getTime() - 60_000),
      now,
    });
    const deleted = await deleteEvent(
      { eventId: event._id.toHexString(), googleSubject: owner.subject },
      now,
    );
    expect(deleted.status).toBe("DELETED");
    await expect(
      database.collection("activeEventMemberships").countDocuments({ eventId: event._id }),
    ).resolves.toBe(0);
    await expect(
      database.collection("eventMembers").countDocuments({ eventId: event._id }),
    ).resolves.toBe(1);
  });

  it("restores an active event with all organizer locks and handles concurrent retries", async () => {
    const now = new Date();
    const owner = await createOrganizer("restore_owner", now);
    const coOrganizer = await createOrganizer("restore_co", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60 * 60 * 1000),
      coOrganizer,
      now,
    });
    await deleteEvent({ eventId: event._id.toHexString(), googleSubject: owner.subject }, now);
    const restoreInput = { eventId: event._id.toHexString(), googleSubject: owner.subject };
    const results = await Promise.all([
      restoreEvent(restoreInput, new Date(now.getTime() + 1_000)),
      restoreEvent(restoreInput, new Date(now.getTime() + 1_000)),
    ]);
    expect(results.map((result) => result.status)).toEqual(["ACTIVE", "ACTIVE"]);
    await expect(
      database.collection("activeEventMemberships").countDocuments({ eventId: event._id }),
    ).resolves.toBe(2);
  });

  it("rejects restoration after 30 days and leaves the event deleted", async () => {
    const now = new Date();
    const owner = await createOrganizer("expired_owner", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000),
      now,
    });
    await deleteEvent({ eventId: event._id.toHexString(), googleSubject: owner.subject }, now);
    await expect(
      restoreEvent(
        { eventId: event._id.toHexString(), googleSubject: owner.subject },
        new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
      ),
    ).rejects.toMatchObject({ code: "RESTORE_WINDOW_EXPIRED" });
    await expect(findEventById(database, event._id.toHexString())).resolves.toMatchObject({
      status: "DELETED",
    });
  });

  it("restores past-deadline events as archived without reacquiring locks", async () => {
    const now = new Date();
    const owner = await createOrganizer("archived_restore_owner", now);
    const coOrganizer = await createOrganizer("archived_restore_co", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() - 1),
      coOrganizer,
      now,
    });
    await deleteEvent({ eventId: event._id.toHexString(), googleSubject: owner.subject }, now);
    const restored = await restoreEvent(
      { eventId: event._id.toHexString(), googleSubject: owner.subject },
      now,
    );
    expect(restored.status).toBe("ARCHIVED");
    expect(restored.archivedAt).toEqual(now);
    await expect(
      database.collection("activeEventMemberships").countDocuments({ eventId: event._id }),
    ).resolves.toBe(0);
  });

  it("rejects restoration when an organizer has another active event without partial changes", async () => {
    const now = new Date();
    const owner = await createOrganizer("conflict_restore_owner", now);
    const coOrganizer = await createOrganizer("conflict_restore_co", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60 * 60 * 1000),
      coOrganizer,
      now,
    });
    await deleteEvent({ eventId: event._id.toHexString(), googleSubject: owner.subject }, now);
    const otherOwner = await createOrganizer("conflict_other_owner", now);
    const otherEvent = await createLifecycleEvent(otherOwner, {
      archiveAt: new Date(now.getTime() + 60 * 60 * 1000),
      now,
    });
    await insertActiveEventMembership(database, {
      userId: coOrganizer.id,
      eventId: otherEvent._id,
      role: "CO_ORGANIZER",
      createdAt: now,
    });
    await expect(
      restoreEvent({ eventId: event._id.toHexString(), googleSubject: owner.subject }, now),
    ).rejects.toMatchObject({ code: "ACTIVE_EVENT_CONFLICT" });
    await expect(findEventById(database, event._id.toHexString())).resolves.toMatchObject({
      status: "DELETED",
    });
    await expect(
      database.collection("activeEventMemberships").countDocuments({ eventId: event._id }),
    ).resolves.toBe(0);
    await expect(findActiveEventMembershipByUser(database, coOrganizer.id)).resolves.toMatchObject({
      eventId: otherEvent._id,
    });
  });

  it("lists an Owner's active, archived, and recoverable deleted events", async () => {
    const now = new Date();
    const owner = await createOrganizer("dashboard_owner", now);
    const deletedEvent = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60 * 60 * 1000),
      now,
    });
    await deleteEvent(
      { eventId: deletedEvent._id.toHexString(), googleSubject: owner.subject },
      now,
    );
    const activeEvent = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60 * 60 * 1000),
      now,
    });
    const archivedEvent = await createLifecycleEvent(owner, {
      status: "ARCHIVED",
      archiveAt: new Date(now.getTime() - 60 * 60 * 1000),
      now,
    });

    const dashboard = await getOrganizerDashboard(owner.subject, now);
    expect(dashboard.activeEvents.map((event) => event.id)).toContain(
      activeEvent._id.toHexString(),
    );
    expect(dashboard.archivedEvents.map((event) => event.id)).toContain(
      archivedEvent._id.toHexString(),
    );
    expect(dashboard.deletedEvents).toMatchObject([
      { id: deletedEvent._id.toHexString(), role: "OWNER", canRestore: true },
    ]);
  });

  it("does not expose a deleted event in a Co-organizer dashboard", async () => {
    const now = new Date();
    const owner = await createOrganizer("dashboard_co_owner", now);
    const coOrganizer = await createOrganizer("dashboard_co_member", now);
    const deletedEvent = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60 * 60 * 1000),
      coOrganizer,
      now,
    });
    await deleteEvent(
      { eventId: deletedEvent._id.toHexString(), googleSubject: owner.subject },
      now,
    );
    const archivedOwner = await createOrganizer("dashboard_archived_owner", now);
    const archivedEvent = await createLifecycleEvent(archivedOwner, {
      status: "ARCHIVED",
      archiveAt: new Date(now.getTime() - 60 * 60 * 1000),
      coOrganizer,
      now,
    });

    const dashboard = await getOrganizerDashboard(coOrganizer.subject, now);
    expect(dashboard.canSeeDeletedEvents).toBe(false);
    expect(dashboard.deletedEvents).toHaveLength(0);
    expect(dashboard.archivedEvents.map((event) => event.id)).toContain(
      archivedEvent._id.toHexString(),
    );
  });

  it("rotates invitation and gallery links using hashes, grace windows, and immediate gallery invalidation", async () => {
    process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION = rotationTokenKeyVersion;
    await registerEventTokenKeyVersion(database, rotationTokenKeyVersion);
    const now = new Date();
    const owner = await createOrganizer("link_owner", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60 * 60 * 1000),
      now,
    });
    const firstInvitation = await rotateInvitationLink(
      { eventId: event._id.toHexString(), googleSubject: owner.subject },
      now,
    );
    const firstInvitationToken = new URL(firstInvitation.url).pathname.split("/")[5];
    if (!firstInvitationToken) throw new Error("Invitation link token was not returned.");
    const secondInvitation = await rotateInvitationLink(
      { eventId: event._id.toHexString(), googleSubject: owner.subject },
      now,
    );
    const secondInvitationToken = new URL(secondInvitation.url).pathname.split("/")[5];
    if (!secondInvitationToken) throw new Error("Rotated invitation token was not returned.");
    expect(firstInvitation.previousValidUntil).toEqual(
      new Date(now.getTime() + 24 * 60 * 60 * 1000),
    );
    await expect(verifyInvitationToken(firstInvitationToken, now)).resolves.toMatchObject({
      event: { _id: event._id },
    });
    await expect(
      verifyInvitationToken(firstInvitationToken, new Date(now.getTime() + 24 * 60 * 60 * 1000)),
    ).resolves.toBeNull();
    await expect(verifyInvitationToken(secondInvitationToken, now)).resolves.toMatchObject({
      event: { _id: event._id },
    });

    const firstGallery = await rotateGalleryLink(
      { eventId: event._id.toHexString(), googleSubject: owner.subject },
      now,
    );
    const firstGalleryToken = new URL(firstGallery.url).pathname.split("/")[5];
    if (!firstGalleryToken) throw new Error("Gallery link token was not returned.");
    const secondGallery = await rotateGalleryLink(
      { eventId: event._id.toHexString(), googleSubject: owner.subject },
      now,
    );
    const secondGalleryToken = new URL(secondGallery.url).pathname.split("/")[5];
    if (!secondGalleryToken) throw new Error("Rotated gallery token was not returned.");
    await expect(verifyGalleryToken(firstGalleryToken, now)).resolves.toBeNull();
    await expect(verifyGalleryToken(secondGalleryToken, now)).resolves.toMatchObject({
      event: { _id: event._id },
    });
    const stored = await findEventById(database, event._id.toHexString());
    for (const token of [
      firstInvitationToken,
      secondInvitationToken,
      firstGalleryToken,
      secondGalleryToken,
    ]) {
      expect(JSON.stringify(stored)).not.toContain(token);
    }
  });

  it("rotates a gallery link independently and immediately invalidates the prior link", async () => {
    process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION = rotationTokenKeyVersion;
    await registerEventTokenKeyVersion(database, rotationTokenKeyVersion);
    const now = new Date();
    const owner = await createOrganizer("independent_gallery_owner", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60 * 60 * 1000),
      now,
    });

    const first = await rotateGalleryLink(
      { eventId: event._id.toHexString(), googleSubject: owner.subject },
      now,
    );
    const firstToken = new URL(first.url).pathname.split("/")[5];
    if (!firstToken) throw new Error("Gallery link token was not returned.");
    await expect(verifyGalleryToken(firstToken, now)).resolves.toMatchObject({
      event: { _id: event._id },
    });

    const second = await rotateGalleryLink(
      { eventId: event._id.toHexString(), googleSubject: owner.subject },
      now,
    );
    const secondToken = new URL(second.url).pathname.split("/")[5];
    if (!secondToken) throw new Error("Rotated gallery link token was not returned.");
    await expect(verifyGalleryToken(firstToken, now)).resolves.toBeNull();
    await expect(verifyGalleryToken(secondToken, now)).resolves.toMatchObject({
      event: { _id: event._id },
    });
  });

  it("persists only fields allowed by the invitation and gallery token schemas", async () => {
    process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION = rotationTokenKeyVersion;
    await registerEventTokenKeyVersion(database, rotationTokenKeyVersion);
    const now = new Date();
    const owner = await createOrganizer("token_schema_owner", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60 * 60 * 1000),
      now,
    });
    const input = { eventId: event._id.toHexString(), googleSubject: owner.subject };

    await rotateInvitationLink(input, now);
    await rotateGalleryLink(input, now);

    const stored = await findEventById(database, event._id.toHexString());
    expect(stored?.invitationTokens.length).toBeGreaterThan(0);
    for (const token of stored!.invitationTokens) {
      expect(Object.keys(token).sort()).toEqual(
        ["hash", "keyVersion", "status", "tokenVersion", "validUntil"].sort(),
      );
    }
    expect(stored?.galleryTokens).toHaveLength(1);
    expect(Object.keys(stored!.galleryTokens[0]).sort()).toEqual(
      ["hash", "keyVersion", "tokenVersion"].sort(),
    );
  });

  it("serializes concurrent invitation-link rotations without duplicate token versions", async () => {
    process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION = rotationTokenKeyVersion;
    await registerEventTokenKeyVersion(database, rotationTokenKeyVersion);
    const now = new Date();
    const owner = await createOrganizer("concurrent_link_owner", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60 * 60 * 1000),
      now,
    });
    const input = { eventId: event._id.toHexString(), googleSubject: owner.subject };
    const links = await Promise.all([
      rotateInvitationLink(input, now),
      rotateInvitationLink(input, now),
    ]);
    expect(links).toHaveLength(2);
    const stored = await findEventById(database, event._id.toHexString());
    expect(stored?.invitationTokens.filter((token) => token.status === "CURRENT")).toHaveLength(1);
    expect(stored?.invitationTokens.filter((token) => token.status === "PREVIOUS")).toHaveLength(1);
    expect(new Set(stored?.invitationTokens.map((token) => token.tokenVersion)).size).toBe(2);
  });

  it("does not allow co-organizers to rotate either secure event link", async () => {
    process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION = rotationTokenKeyVersion;
    const now = new Date();
    const owner = await createOrganizer("link_permission_owner", now);
    const coOrganizer = await createOrganizer("link_permission_co", now);
    const event = await createLifecycleEvent(owner, {
      archiveAt: new Date(now.getTime() + 60 * 60 * 1000),
      coOrganizer,
      now,
    });
    const input = { eventId: event._id.toHexString(), googleSubject: coOrganizer.subject };
    await expect(rotateInvitationLink(input, now)).rejects.toMatchObject({
      code: "EVENT_NOT_FOUND",
    });
    await expect(rotateGalleryLink(input, now)).rejects.toMatchObject({
      code: "EVENT_NOT_FOUND",
    });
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
          theme: "superhero",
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
            theme: "superhero",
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
