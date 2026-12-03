import { existsSync } from "node:fs";
import { MongoClient } from "mongodb";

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
    options: {
      unique: true,
      name: "uq_events_invitation_token_hash",
      partialFilterExpression: { "invitationTokens.hash": { $type: "string" } },
    },
  },
  {
    collection: "events",
    keys: { galleryTokenHash: 1 },
    options: {
      unique: true,
      name: "uq_events_gallery_token_hash",
      partialFilterExpression: { galleryTokenHash: { $type: "string" } },
    },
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
    keys: { email: 1, status: 1 },
    options: { name: "ix_event_members_email_status" },
  },
  {
    collection: "activeEventMemberships",
    keys: { userId: 1 },
    options: { unique: true, name: "uq_active_event_memberships_user" },
  },
];

const client = new MongoClient(mongoUri);

try {
  await client.connect();
  const database = client.db(databaseName);

  for (const definition of indexDefinitions) {
    await database
      .collection(definition.collection)
      .createIndex(definition.keys, definition.options);
  }

  console.info(`MongoDB indexes are ready for database "${databaseName}".`);
} finally {
  await client.close();
}
