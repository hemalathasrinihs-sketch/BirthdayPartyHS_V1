import { createHash } from "node:crypto";
import { ReadPreference, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { parseEventTokenKeyring } from "@/server/config/event-token-keyring";
import {
  generateEventToken,
  hashEventToken,
  verifyEventToken,
} from "@/server/security/event-tokens";
import {
  EVENT_TOKEN_KEY_VERSIONS_COLLECTION,
  getEventTokenKeyVersionStatus,
  registerEventTokenKeyVersion,
  revokeEventTokenKeyVersion,
} from "@/server/security/event-token-key-registry";

const keyV1 = Buffer.alloc(32, 11).toString("base64url");
const keyV2 = Buffer.alloc(32, 12).toString("base64url");
const keyringV1 = parseEventTokenKeyring(JSON.stringify({ v1: keyV1, v2: keyV2 }), "v1");
const EVENT_ID = "507f1f77bcf86cd799439011";

function createRegistryDatabase(initialStatus: "ACTIVE" | "REVOKED" | null = "ACTIVE") {
  const statuses = new Map<string, "ACTIVE" | "REVOKED" | null>();
  let defaultStatus = initialStatus;
  const findOne = vi.fn(async (filter: { _id: string }) => {
    const status = statuses.has(filter._id) ? statuses.get(filter._id) : defaultStatus;
    return status ? { _id: filter._id, status } : null;
  });
  const updateOne = vi.fn(async (_filter, update, options) => {
    const keyVersion = _filter._id as string;
    const currentStatus = statuses.has(keyVersion) ? statuses.get(keyVersion) : defaultStatus;
    if (update.$set?.status) statuses.set(keyVersion, update.$set.status);
    else if (!currentStatus && update.$setOnInsert?.status) {
      statuses.set(keyVersion, update.$setOnInsert.status);
    }
    return { acknowledged: options.writeConcern?.w === "majority" };
  });
  const collection = vi.fn(() => ({ findOne, updateOne }));
  const database = { collection } as unknown as Db;

  return {
    database,
    collection,
    findOne,
    updateOne,
    setStatus: (next: typeof defaultStatus, keyVersion = "v1") => statuses.set(keyVersion, next),
    setDefaultStatus: (next: typeof defaultStatus) => (defaultStatus = next),
  };
}

describe("event token generation and key-version registry", () => {
  it("derives stable 256-bit tokens separated by event, purpose, key, and token versions", async () => {
    const registry = createRegistryDatabase();
    const invitation = await generateEventToken(registry.database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "invitation",
      tokenVersion: 1,
    });
    const reloadedKeyring = parseEventTokenKeyring(JSON.stringify({ v1: keyV1, v2: keyV2 }), "v1");

    expect(invitation.token).toHaveLength(43);
    expect(invitation).not.toHaveProperty("hash");
    expect(invitation.metadata).not.toHaveProperty("token");
    expect(invitation.metadata.hash).toBe(
      createHash("sha256").update(invitation.token).digest("hex"),
    );
    expect(hashEventToken(invitation.token)).toBe(invitation.metadata.hash);
    expect(
      (
        await generateEventToken(registry.database, reloadedKeyring, {
          eventId: EVENT_ID,
          purpose: "invitation",
          tokenVersion: 1,
        })
      ).token,
    ).toBe(invitation.token);
    expect(
      (
        await generateEventToken(registry.database, keyringV1, {
          eventId: EVENT_ID,
          purpose: "gallery",
          tokenVersion: 1,
        })
      ).token,
    ).not.toBe(invitation.token);
    expect(
      (
        await generateEventToken(registry.database, keyringV1, {
          eventId: EVENT_ID,
          purpose: "invitation",
          tokenVersion: 2,
        })
      ).token,
    ).not.toBe(invitation.token);

    const keyringV2Active = parseEventTokenKeyring(JSON.stringify({ v1: keyV1, v2: keyV2 }), "v2");
    expect(
      (
        await generateEventToken(registry.database, keyringV2Active, {
          eventId: EVENT_ID,
          purpose: "invitation",
          tokenVersion: 1,
        })
      ).token,
    ).not.toBe(invitation.token);
  });

  it("reads registry status from primary with majority read concern on every verification", async () => {
    const { database, collection, findOne } = createRegistryDatabase();
    const token = await generateEventToken(database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "invitation",
      tokenVersion: 1,
    });

    await expect(verifyEventToken(database, keyringV1, token.token, token.metadata)).resolves.toBe(
      true,
    );
    await expect(verifyEventToken(database, keyringV1, token.token, token.metadata)).resolves.toBe(
      true,
    );

    expect(collection).toHaveBeenCalledWith(EVENT_TOKEN_KEY_VERSIONS_COLLECTION, {
      readPreference: ReadPreference.primary,
    });
    expect(findOne).toHaveBeenCalledTimes(3);
    expect(findOne).toHaveBeenCalledWith(
      { _id: "v1" },
      { readPreference: ReadPreference.primary, readConcern: { level: "majority" } },
    );
  });

  it("fails closed for revoked, missing, unavailable, mismatched, or malformed tokens", async () => {
    const registry = createRegistryDatabase("ACTIVE");
    const token = await generateEventToken(registry.database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "invitation",
      tokenVersion: 1,
    });
    const revoked = createRegistryDatabase("REVOKED");
    const missing = createRegistryDatabase(null);
    const unavailableCollection = vi.fn(() => ({
      findOne: vi.fn().mockRejectedValue(new Error("offline")),
    }));
    const unavailableDatabase = { collection: unavailableCollection } as unknown as Db;
    const active = createRegistryDatabase("ACTIVE");
    const wrongToken = `${token.token[0] === "A" ? "B" : "A"}${token.token.slice(1)}`;

    await expect(
      verifyEventToken(revoked.database, keyringV1, token.token, token.metadata),
    ).resolves.toBe(false);
    expect(revoked.findOne).toHaveBeenCalledOnce();
    await expect(
      verifyEventToken(missing.database, keyringV1, token.token, token.metadata),
    ).resolves.toBe(false);
    await expect(
      verifyEventToken(unavailableDatabase, keyringV1, token.token, token.metadata),
    ).resolves.toBe(false);
    expect(unavailableCollection).toHaveBeenCalledOnce();
    expect(unavailableCollection.mock.results[0]?.value.findOne).toHaveBeenCalledOnce();
    await expect(
      verifyEventToken(active.database, keyringV1, wrongToken, token.metadata),
    ).resolves.toBe(false);
    await expect(
      verifyEventToken(active.database, keyringV1, token.token, {
        ...token.metadata,
        hash: "invalid",
      }),
    ).resolves.toBe(false);
  });

  it("looks up the registry before rejecting an expired invitation token", async () => {
    const { database, findOne } = createRegistryDatabase("ACTIVE");
    const invitation = await generateEventToken(database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "invitation",
      tokenVersion: 5,
    });
    const metadata = { ...invitation.metadata, validUntil: new Date("2026-12-08T00:00:00.000Z") };

    await expect(
      verifyEventToken(
        database,
        keyringV1,
        invitation.token,
        metadata,
        new Date("2026-12-09T00:00:00.000Z"),
      ),
    ).resolves.toBe(false);
    expect(findOne).toHaveBeenCalledTimes(2); // generation plus this verification
  });

  it("looks up the registry before rejecting an invalid stored hash", async () => {
    const { database, findOne } = createRegistryDatabase("ACTIVE");
    const invitation = await generateEventToken(database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "invitation",
      tokenVersion: 6,
    });

    await expect(
      verifyEventToken(database, keyringV1, invitation.token, {
        ...invitation.metadata,
        hash: "not-a-sha256-hash",
      }),
    ).resolves.toBe(false);
    expect(findOne).toHaveBeenCalledTimes(2); // generation plus this verification
  });

  it("rejects malformed inputs without an extractable key version without querying the registry", async () => {
    const { database, collection } = createRegistryDatabase("ACTIVE");

    await expect(
      verifyEventToken(database, keyringV1, "malformed", {
        eventId: EVENT_ID,
        purpose: "invitation",
        keyVersion: "bad/version",
        tokenVersion: 1,
        hash: "invalid",
      }),
    ).resolves.toBe(false);
    expect(collection).not.toHaveBeenCalled();
  });

  it("refuses to generate a token for a missing or revoked active key version", async () => {
    const revoked = createRegistryDatabase("REVOKED");
    const missing = createRegistryDatabase(null);
    const input = { eventId: EVENT_ID, purpose: "gallery" as const, tokenVersion: 1 };

    await expect(generateEventToken(revoked.database, keyringV1, input)).rejects.toThrow(
      "Active event token key version is not registered.",
    );
    await expect(generateEventToken(missing.database, keyringV1, input)).rejects.toThrow(
      "Active event token key version is not registered.",
    );
  });

  it("revokes a previous invitation immediately even while its ordinary grace window is open", async () => {
    const registry = createRegistryDatabase("ACTIVE");
    const previousInvitation = await generateEventToken(registry.database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "invitation",
      tokenVersion: 3,
    });
    previousInvitation.metadata.status = "PREVIOUS";
    previousInvitation.metadata.validUntil = new Date("2026-12-10T00:00:00.000Z");
    await expect(
      verifyEventToken(
        registry.database,
        keyringV1,
        previousInvitation.token,
        previousInvitation.metadata,
        new Date("2026-12-09T12:00:00.000Z"),
      ),
    ).resolves.toBe(true);

    registry.setStatus("REVOKED");
    await expect(
      verifyEventToken(
        registry.database,
        keyringV1,
        previousInvitation.token,
        previousInvitation.metadata,
        new Date("2026-12-09T12:00:00.000Z"),
      ),
    ).resolves.toBe(false);
  });

  it("rejects an invitation token at and after its 24-hour expiry", async () => {
    const registry = createRegistryDatabase();
    const previousInvitation = await generateEventToken(registry.database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "invitation",
      tokenVersion: 4,
    });
    const validUntil = new Date("2026-12-10T00:00:00.000Z");
    const metadata = { ...previousInvitation.metadata, status: "PREVIOUS" as const, validUntil };

    await expect(
      verifyEventToken(
        registry.database,
        keyringV1,
        previousInvitation.token,
        metadata,
        new Date("2026-12-09T23:59:59.999Z"),
      ),
    ).resolves.toBe(true);
    await expect(
      verifyEventToken(
        registry.database,
        keyringV1,
        previousInvitation.token,
        metadata,
        validUntil,
      ),
    ).resolves.toBe(false);
    await expect(
      verifyEventToken(
        registry.database,
        keyringV1,
        previousInvitation.token,
        metadata,
        new Date(validUntil.getTime() + 1),
      ),
    ).resolves.toBe(false);
  });

  it("rejects invitation metadata with missing or unknown status", async () => {
    const registry = createRegistryDatabase();
    const invitation = await generateEventToken(registry.database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "invitation",
      tokenVersion: 9,
    });
    const statuslessMetadata = { ...invitation.metadata };
    delete statuslessMetadata.status;
    delete statuslessMetadata.validUntil;

    await expect(
      verifyEventToken(registry.database, keyringV1, invitation.token, statuslessMetadata),
    ).resolves.toBe(false);
    await expect(
      verifyEventToken(registry.database, keyringV1, invitation.token, {
        ...invitation.metadata,
        status: "UNKNOWN",
      } as never),
    ).resolves.toBe(false);
  });

  it("rejects CURRENT invitation metadata with malformed expiry values", async () => {
    const registry = createRegistryDatabase();
    const invitation = await generateEventToken(registry.database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "invitation",
      tokenVersion: 10,
    });

    for (const validUntil of [new Date(Number.NaN), "not-a-date"]) {
      await expect(
        verifyEventToken(registry.database, keyringV1, invitation.token, {
          ...invitation.metadata,
          validUntil,
        } as never),
      ).resolves.toBe(false);
    }
  });

  it("verifies gallery tokens without invitation status and rejects malformed gallery metadata", async () => {
    const registry = createRegistryDatabase();
    const gallery = await generateEventToken(registry.database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "gallery",
      tokenVersion: 1,
    });
    const galleryMetadata = { ...gallery.metadata };
    delete galleryMetadata.status;
    delete galleryMetadata.validUntil;

    await expect(
      verifyEventToken(registry.database, keyringV1, gallery.token, galleryMetadata),
    ).resolves.toBe(true);
    await expect(
      verifyEventToken(registry.database, keyringV1, gallery.token, {
        ...galleryMetadata,
        hash: "malformed",
      }),
    ).resolves.toBe(false);
  });

  it("fails closed when a previous invitation token has no expiration", async () => {
    const registry = createRegistryDatabase();
    const invitation = await generateEventToken(registry.database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "invitation",
      tokenVersion: 7,
    });

    await expect(
      verifyEventToken(registry.database, keyringV1, invitation.token, {
        ...invitation.metadata,
        status: "PREVIOUS",
        validUntil: null,
      }),
    ).resolves.toBe(false);
  });

  it("rejects a previous invitation token derived with a different key version", async () => {
    const registry = createRegistryDatabase();
    const invitation = await generateEventToken(registry.database, keyringV1, {
      eventId: EVENT_ID,
      purpose: "invitation",
      tokenVersion: 8,
    });

    await expect(
      verifyEventToken(registry.database, keyringV1, invitation.token, {
        ...invitation.metadata,
        keyVersion: "v2",
        status: "PREVIOUS",
        validUntil: new Date("2026-12-11T00:00:00.000Z"),
      }),
    ).resolves.toBe(false);
  });

  it("registers versions without reactivating a revoked record", async () => {
    const { database, updateOne, findOne } = createRegistryDatabase("REVOKED");

    await expect(registerEventTokenKeyVersion(database, "v1", new Date(0))).resolves.toBe(
      "REVOKED",
    );
    expect(updateOne).toHaveBeenCalledWith(
      { _id: "v1" },
      {
        $set: { updatedAt: new Date(0) },
        $setOnInsert: { status: "ACTIVE", createdAt: new Date(0) },
      },
      { upsert: true, writeConcern: { w: "majority" } },
    );
    expect(findOne).toHaveBeenCalledOnce();
  });

  it("revokes key versions with majority write concern", async () => {
    const { database, collection, updateOne } = createRegistryDatabase();
    const now = new Date("2026-12-09T00:00:00.000Z");

    await revokeEventTokenKeyVersion(database, "v1", now);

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

  it("does not report revocation success without an acknowledged majority write", async () => {
    const updateOne = vi.fn().mockResolvedValue({ acknowledged: false });
    const database = { collection: vi.fn(() => ({ updateOne })) } as unknown as Db;

    await expect(revokeEventTokenKeyVersion(database, "v1")).rejects.toThrow(
      "Key-version revocation was not acknowledged.",
    );
  });

  it("uses a majority primary read for direct registry lookups", async () => {
    const { database, findOne } = createRegistryDatabase("ACTIVE");

    await expect(getEventTokenKeyVersionStatus(database, "v1")).resolves.toBe("ACTIVE");
    expect(findOne).toHaveBeenCalledWith(
      { _id: "v1" },
      { readPreference: ReadPreference.primary, readConcern: { level: "majority" } },
    );
  });
});
