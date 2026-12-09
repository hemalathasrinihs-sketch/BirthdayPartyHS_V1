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

export async function getEventTokenKeyVersionStatus(
  database: Db,
  keyVersion: string,
): Promise<EventTokenKeyVersionStatus | null> {
  const document = await getRegistryCollection(database).findOne(
    { _id: keyVersion },
    {
      readPreference: ReadPreference.primary,
      readConcern: { level: "majority" },
    },
  );

  if (document?.status === "ACTIVE" || document?.status === "REVOKED") return document.status;
  return null;
}

/** Registers a new key version without ever reactivating a revoked version. */
export async function registerEventTokenKeyVersion(
  database: Db,
  keyVersion: string,
  now = new Date(),
): Promise<EventTokenKeyVersionStatus | null> {
  const result = await getRegistryCollection(database).updateOne(
    { _id: keyVersion },
    {
      $set: { updatedAt: now },
      $setOnInsert: { status: "ACTIVE", createdAt: now },
    },
    { upsert: true, writeConcern: { w: "majority" } },
  );

  if (!result.acknowledged) throw new Error("Key-version registration was not acknowledged.");
  return getEventTokenKeyVersionStatus(database, keyVersion);
}

/**
 * Revocation is effective only after MongoDB acknowledges the write with
 * majority write concern. Writes are routed to the primary by the driver.
 */
export async function revokeEventTokenKeyVersion(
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
