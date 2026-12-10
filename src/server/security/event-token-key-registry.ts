import type { Db } from "mongodb";
import {
  findEventTokenKeyVersion,
  registerEventTokenKeyVersionRecord,
  revokeEventTokenKeyVersionRecord,
  type EventTokenKeyVersionStatus,
} from "@/server/db/event-token-key-versions.repository";

export { EVENT_TOKEN_KEY_VERSIONS_COLLECTION } from "@/server/db/event-token-key-versions.repository";
export type {
  EventTokenKeyVersionDocument,
  EventTokenKeyVersionStatus,
} from "@/server/db/event-token-key-versions.repository";

export async function getEventTokenKeyVersionStatus(
  database: Db,
  keyVersion: string,
): Promise<EventTokenKeyVersionStatus | null> {
  const document = await findEventTokenKeyVersion(database, keyVersion);
  return document?.status ?? null;
}

/** Registers a new key version without ever reactivating a revoked version. */
export async function registerEventTokenKeyVersion(
  database: Db,
  keyVersion: string,
  now = new Date(),
): Promise<EventTokenKeyVersionStatus | null> {
  const document = await registerEventTokenKeyVersionRecord(database, keyVersion, now);
  return document?.status ?? null;
}

/** Revocation is effective only after MongoDB acknowledges the majority write. */
export async function revokeEventTokenKeyVersion(
  database: Db,
  keyVersion: string,
  now = new Date(),
): Promise<void> {
  return revokeEventTokenKeyVersionRecord(database, keyVersion, now);
}
