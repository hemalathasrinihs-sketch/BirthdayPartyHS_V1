import { ReadPreference, type Db } from "mongodb";

export const EVENT_TOKEN_KEY_VERSIONS_COLLECTION = "eventTokenKeyVersions";

export type EventTokenKeyVersionStatus = "ACTIVE" | "REVOKED";

export type EventTokenKeyVersionDocument = {
  _id: string;
  status: EventTokenKeyVersionStatus;
  createdAt: Date;
  updatedAt: Date;
  revokedAt?: Date;
};

function getRegistryCollection(database: Db) {
  return database.collection<EventTokenKeyVersionDocument>(EVENT_TOKEN_KEY_VERSIONS_COLLECTION, {
    readPreference: ReadPreference.primary,
  });
}

export async function findEventTokenKeyVersion(
  database: Db,
  keyVersion: string,
): Promise<EventTokenKeyVersionDocument | null> {
  const document = await getRegistryCollection(database).findOne(
    { _id: keyVersion },
    {
      readPreference: ReadPreference.primary,
      readConcern: { level: "majority" },
    },
  );
  if (document?.status === "ACTIVE" || document?.status === "REVOKED") return document;
  return null;
}

export async function registerEventTokenKeyVersionRecord(
  database: Db,
  keyVersion: string,
  now = new Date(),
): Promise<EventTokenKeyVersionDocument | null> {
  const result = await getRegistryCollection(database).updateOne(
    { _id: keyVersion },
    {
      $set: { updatedAt: now },
      $setOnInsert: { status: "ACTIVE", createdAt: now },
    },
    { upsert: true, writeConcern: { w: "majority" } },
  );

  if (!result.acknowledged) throw new Error("Key-version registration was not acknowledged.");
  return findEventTokenKeyVersion(database, keyVersion);
}

export async function revokeEventTokenKeyVersionRecord(
  database: Db,
  keyVersion: string,
  now = new Date(),
): Promise<void> {
  const result = await getRegistryCollection(database).updateOne(
    { _id: keyVersion },
    {
      $set: { status: "REVOKED", updatedAt: now, revokedAt: now },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true, writeConcern: { w: "majority" } },
  );

  if (!result.acknowledged) throw new Error("Key-version revocation was not acknowledged.");
}
