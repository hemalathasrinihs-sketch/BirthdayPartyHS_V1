import { MongoClient } from "mongodb";
import type { ClientSession, Db, TransactionOptions } from "mongodb";
import { getServerEnv } from "@/server/config/env";

type MongoGlobal = typeof globalThis & {
  __birthdayPartyMongoClientPromise?: Promise<MongoClient>;
};

const mongoGlobal = globalThis as MongoGlobal;

export async function getMongoClient(): Promise<MongoClient> {
  const { MONGODB_URI } = getServerEnv();
  mongoGlobal.__birthdayPartyMongoClientPromise ??= new MongoClient(MONGODB_URI).connect();
  return mongoGlobal.__birthdayPartyMongoClientPromise;
}

export async function getDatabase(): Promise<Db> {
  const { MONGODB_DB } = getServerEnv();
  const client = await getMongoClient();
  return client.db(MONGODB_DB);
}

/**
 * Runs database work in a MongoDB transaction and always closes its session.
 * Keep external side effects out of the callback because the driver may retry it.
 */
export async function withMongoTransaction<T>(
  operation: (database: Db, session: ClientSession) => Promise<T>,
  options?: TransactionOptions,
): Promise<T> {
  const { MONGODB_DB } = getServerEnv();
  const client = await getMongoClient();
  const session = client.startSession();

  try {
    let result: T | undefined;
    await session.withTransaction(async () => {
      result = await operation(client.db(MONGODB_DB), session);
      return result;
    }, options);

    return result as T;
  } finally {
    await session.endSession();
  }
}
