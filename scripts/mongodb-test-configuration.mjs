export const APPROVED_MONGODB_TEST_URI = "mongodb://localhost:27018/?directConnection=true";

export function getMongoIntegrationTestConfiguration(environment) {
  const optIn = environment.RUN_MONGODB_INTEGRATION_TESTS;

  if (optIn !== "true") {
    if (optIn && optIn !== "false") {
      throw new Error(
        "RUN_MONGODB_INTEGRATION_TESTS must be exactly 'true' to enable integration tests.",
      );
    }

    return { enabled: false };
  }

  if (environment.MONGODB_TEST_URI !== APPROVED_MONGODB_TEST_URI) {
    throw new Error(
      `MONGODB_TEST_URI must exactly match the local Compose endpoint: ${APPROVED_MONGODB_TEST_URI}`,
    );
  }

  const databaseName = environment.MONGODB_TEST_DB;
  if (!databaseName || !/^birthday_party_test(?:_[a-zA-Z0-9_-]+)?$/.test(databaseName)) {
    throw new Error(
      'MONGODB_TEST_DB must be "birthday_party_test" or start with "birthday_party_test_".',
    );
  }

  return {
    enabled: true,
    uri: APPROVED_MONGODB_TEST_URI,
    databaseName,
  };
}
