import { existsSync } from "node:fs";
import { MongoClient } from "mongodb";
import { auditMembershipEmailCompatibility } from "../src/modules/memberships/membership-email-compatibility.mjs";

if ((!process.env.MONGODB_URI || !process.env.MONGODB_DB) && existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

const mongoUri = process.env.MONGODB_URI;
const databaseName = process.env.MONGODB_DB;

if (!mongoUri || !databaseName) {
  throw new Error("MONGODB_URI and MONGODB_DB must be set before provisioning indexes.");
}

const indexDefinitions = [
  {
    collection: "users",
    keys: { googleSubject: 1 },
    // Matches the default index name already created by the Users repository.
    options: { unique: true, name: "googleSubject_1" },
  },
  {
    collection: "events",
    keys: { "invitationTokens.hash": 1 },
    // The multikey unique index prevents token-hash reuse across events. The repository validates
    // the per-event CURRENT/PREVIOUS cardinality because a unique multikey index cannot do that.
    options: {
      unique: true,
      name: "uq_events_invitation_token_hash",
      partialFilterExpression: { "invitationTokens.hash": { $type: "string" } },
    },
  },
  {
    collection: "events",
    keys: { "galleryTokens.hash": 1 },
    // Existing databases may retain uq_events_gallery_token_hash on the legacy singular field.
    // This provisioner intentionally leaves that index untouched; removal requires approval.
    options: {
      unique: true,
      name: "uq_events_gallery_tokens_hash",
      partialFilterExpression: { "galleryTokens.hash": { $type: "string" } },
    },
  },
  {
    collection: "eventCreationIdempotency",
    keys: { ownerId: 1, keyHash: 1 },
    options: { unique: true, name: "uq_event_creation_idempotency_owner_key" },
  },
  {
    collection: "eventCreationIdempotency",
    keys: { expiresAt: 1 },
    options: { expireAfterSeconds: 0, name: "ttl_event_creation_idempotency_expires_at" },
  },
  {
    collection: "events",
    keys: { status: 1, archiveAt: 1 },
    options: { name: "ix_events_status_archive_at" },
  },
  {
    collection: "events",
    keys: { status: 1, purgeAt: 1 },
    options: { name: "ix_events_status_purge_at" },
  },
  {
    collection: "eventMembers",
    keys: { eventId: 1, userId: 1 },
    options: {
      unique: true,
      name: "uq_event_members_linked_user",
      partialFilterExpression: { userId: { $type: "objectId" } },
    },
  },
  {
    collection: "eventMembers",
    keys: { eventId: 1, email: 1 },
    options: {
      unique: true,
      name: "uq_event_members_event_email",
      partialFilterExpression: { email: { $type: "string" } },
    },
  },
  {
    collection: "eventMembers",
    keys: { email: 1, status: 1 },
    options: { name: "ix_event_members_email_status" },
  },
  {
    collection: "activeEventMemberships",
    keys: { userId: 1 },
    options: { unique: true, name: "uq_active_event_memberships_user" },
  },
  {
    collection: "activeEventMemberships",
    keys: { eventId: 1 },
    options: { name: "ix_active_event_memberships_event" },
  },
];

const client = new MongoClient(mongoUri);

try {
  await client.connect();
  const database = client.db(databaseName);

  for (const collection of new Set(indexDefinitions.map((definition) => definition.collection))) {
    try {
      await database.createCollection(collection);
    } catch (error) {
      if (error?.code !== 48 && error?.codeName !== "NamespaceExists") throw error;
    }
  }

  const records = await database
    .collection("eventMembers")
    .find({}, { projection: { _id: 1, eventId: 1, email: 1 } })
    .toArray();
  const findings = auditMembershipEmailCompatibility(records);
  if (findings.length)
    throw new Error(
      `Membership email compatibility audit failed; no indexes provisioned: ${JSON.stringify(findings)}`,
    );
  console.info(`Read-only membership email audit passed for ${records.length} records.`);

  const existingEmailIndex = (
    await database.collection("eventMembers").listIndexes().toArray()
  ).find((index) => index.name === "ix_event_members_event_email");
  if (existingEmailIndex) {
    try {
      await database.collection("eventMembers").dropIndex("ix_event_members_event_email");
    } catch (error) {
      if (error?.code !== 27 && error?.codeName !== "IndexNotFound") throw error;
    }
  }

  for (const definition of indexDefinitions) {
    await database
      .collection(definition.collection)
      .createIndex(definition.keys, definition.options);
  }

  console.info(`MongoDB indexes are ready for database "${databaseName}".`);
} finally {
  await client.close();
}
