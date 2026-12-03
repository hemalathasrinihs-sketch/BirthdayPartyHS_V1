import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { Db } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDatabase, withMongoTransaction } from "@/server/db/mongodb";
import { getMongoIntegrationTestConfiguration } from "../../../../scripts/mongodb-test-configuration.mjs";

const integrationConfiguration = getMongoIntegrationTestConfiguration(process.env);
const collectionName = `transaction_probe_${randomUUID().replaceAll("-", "")}`;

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

    database = await getDatabase();
  });

  afterAll(async () => {
    if (database) await database.dropCollection(collectionName).catch(() => undefined);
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
  });
});
