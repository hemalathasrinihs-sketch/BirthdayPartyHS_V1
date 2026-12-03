import { beforeEach, describe, expect, it, vi } from "vitest";

const { database, client, session, mongoClientConstructor } = vi.hoisted(() => {
  const database = {};
  const session = {
    endSession: vi.fn(),
    withTransaction: vi.fn(),
  };
  const client = {
    connect: vi.fn(),
    db: vi.fn(),
    startSession: vi.fn(),
  };

  return {
    database,
    client,
    session,
    mongoClientConstructor: vi.fn(function MockMongoClient() {
      return client;
    }),
  };
});

vi.mock("mongodb", () => ({ MongoClient: mongoClientConstructor }));
vi.mock("@/server/config/env", () => ({
  getServerEnv: () => ({ MONGODB_URI: "mongodb://mongo.test", MONGODB_DB: "birthday_party_test" }),
}));

import { getDatabase, getMongoClient, withMongoTransaction } from "@/server/db/mongodb";

describe("MongoDB connection and transaction helpers", () => {
  beforeEach(() => {
    const mongoGlobal = globalThis as typeof globalThis & {
      __birthdayPartyMongoClientPromise?: Promise<unknown>;
    };
    delete mongoGlobal.__birthdayPartyMongoClientPromise;

    vi.clearAllMocks();
    mongoClientConstructor.mockImplementation(function MockMongoClient() {
      return client;
    });
    client.connect.mockResolvedValue(client);
    client.db.mockReturnValue(database);
    client.startSession.mockReturnValue(session);
    session.endSession.mockResolvedValue(undefined);
    session.withTransaction.mockImplementation(async (callback: () => Promise<unknown>) =>
      callback(),
    );
  });

  it("reuses the cached client and returns the configured database", async () => {
    await expect(getDatabase()).resolves.toBe(database);
    await expect(getMongoClient()).resolves.toBe(client);

    expect(mongoClientConstructor).toHaveBeenCalledOnce();
    expect(mongoClientConstructor).toHaveBeenCalledWith("mongodb://mongo.test");
    expect(client.db).toHaveBeenCalledWith("birthday_party_test");
  });

  it("passes the database and session to the transaction callback and closes the session", async () => {
    const operation = vi.fn(async () => "committed result");
    const transactionOptions = { maxCommitTimeMS: 1_000 };

    await expect(withMongoTransaction(operation, transactionOptions)).resolves.toBe(
      "committed result",
    );

    expect(client.startSession).toHaveBeenCalledOnce();
    expect(session.withTransaction).toHaveBeenCalledOnce();
    expect(session.withTransaction).toHaveBeenCalledWith(expect.any(Function), transactionOptions);
    expect(operation).toHaveBeenCalledWith(database, session);
    expect(session.endSession).toHaveBeenCalledOnce();
  });

  it("closes the session when the transaction callback fails", async () => {
    const failure = new Error("transaction failed");

    await expect(
      withMongoTransaction(async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(session.endSession).toHaveBeenCalledOnce();
  });
});
