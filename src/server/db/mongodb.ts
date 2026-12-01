import { Db, MongoClient } from "mongodb";
import { getServerEnv } from "@/server/config/env";

type MongoGlobal = typeof globalThis & {
  __birthdayPartyMongoClientPromise?: Promise<MongoClient>;
};

const mongoGlobal = globalThis as MongoGlobal;

export async function getDatabase(): Promise<Db> {
  const { MONGODB_URI, MONGODB_DB } = getServerEnv();
  mongoGlobal.__birthdayPartyMongoClientPromise ??= new MongoClient(MONGODB_URI).connect();
  const client = await mongoGlobal.__birthdayPartyMongoClientPromise;
  return client.db(MONGODB_DB);
}
