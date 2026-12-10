import { ReadPreference, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import {
  EVENT_TOKEN_KEY_VERSIONS_COLLECTION,
  findEventTokenKeyVersion,
  registerEventTokenKeyVersionRecord,
  revokeEventTokenKeyVersionRecord,
} from "@/server/db/event-token-key-versions.repository";

function createDatabase(status: "ACTIVE" | "REVOKED" | null = "ACTIVE") {
  const findOne = vi.fn(async () => (status ? { _id: "v1", status } : null));
  const updateOne = vi.fn(async () => ({ acknowledged: true }));
  const collection = vi.fn(() => ({ findOne, updateOne }));
  return {
    database: { collection } as unknown as Db,
    collection,
    findOne,
    updateOne,
  };
}

describe("event token key version repository", () => {
  it("reads current registry status from the primary with majority read concern", async () => {
    const { database, collection, findOne } = createDatabase();

    await expect(findEventTokenKeyVersion(database, "v1")).resolves.toMatchObject({
      status: "ACTIVE",
    });
    expect(collection).toHaveBeenCalledWith(EVENT_TOKEN_KEY_VERSIONS_COLLECTION, {
      readPreference: ReadPreference.primary,
    });
    expect(findOne).toHaveBeenCalledWith(
      { _id: "v1" },
      { readPreference: ReadPreference.primary, readConcern: { level: "majority" } },
    );
  });

  it("registers version metadata without storing key material or reactivating revoked keys", async () => {
    const { database, updateOne } = createDatabase("REVOKED");
    const now = new Date("2026-12-10T00:00:00.000Z");

    await expect(registerEventTokenKeyVersionRecord(database, "v1", now)).resolves.toMatchObject({
      status: "REVOKED",
    });
    expect(updateOne).toHaveBeenCalledWith(
      { _id: "v1" },
      { $set: { updatedAt: now }, $setOnInsert: { status: "ACTIVE", createdAt: now } },
      { upsert: true, writeConcern: { w: "majority" } },
    );
  });

  it("revokes key versions with majority write concern", async () => {
    const { database, collection, updateOne } = createDatabase();
    const now = new Date("2026-12-10T00:00:00.000Z");

    await revokeEventTokenKeyVersionRecord(database, "v1", now);
    expect(collection).toHaveBeenCalledWith(EVENT_TOKEN_KEY_VERSIONS_COLLECTION, {
      readPreference: ReadPreference.primary,
    });
    expect(updateOne).toHaveBeenCalledWith(
      { _id: "v1" },
      {
        $set: { status: "REVOKED", updatedAt: now, revokedAt: now },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true, writeConcern: { w: "majority" } },
    );
  });

  it("fails closed for invalid or missing registry records", async () => {
    const { database } = createDatabase(null);

    await expect(findEventTokenKeyVersion(database, "v1")).resolves.toBeNull();
  });
});
