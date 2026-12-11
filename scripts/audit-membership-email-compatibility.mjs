import { existsSync } from "node:fs";
import { MongoClient } from "mongodb";
import { auditMembershipEmailCompatibility } from "../src/modules/memberships/membership-email-compatibility.mjs";

if ((!process.env.MONGODB_URI || !process.env.MONGODB_DB) && existsSync(".env.local"))
  process.loadEnvFile(".env.local");
const uri = process.env.MONGODB_URI;
const databaseName = process.env.MONGODB_DB;
if (!uri || !databaseName)
  throw new Error("MONGODB_URI and MONGODB_DB must be set for the read-only membership audit.");

const client = new MongoClient(uri);
try {
  await client.connect();
  const records = await client
    .db(databaseName)
    .collection("eventMembers")
    .find({}, { projection: { _id: 1, eventId: 1, email: 1 } })
    .toArray();
  const findings = auditMembershipEmailCompatibility(records);
  console.info(
    JSON.stringify(
      { database: databaseName, records: records.length, passed: findings.length === 0, findings },
      null,
      2,
    ),
  );
  if (findings.length) process.exitCode = 2;
} finally {
  await client.close();
}
