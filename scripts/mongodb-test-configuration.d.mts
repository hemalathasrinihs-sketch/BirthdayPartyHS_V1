export const APPROVED_MONGODB_TEST_URI: "mongodb://localhost:27018/?directConnection=true";

export type MongoIntegrationTestConfiguration =
  | { enabled: false }
  | { enabled: true; uri: typeof APPROVED_MONGODB_TEST_URI; databaseName: string };

export function getMongoIntegrationTestConfiguration(
  environment: Record<string, string | undefined>,
): MongoIntegrationTestConfiguration;
