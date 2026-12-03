import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  APPROVED_MONGODB_TEST_URI,
  getMongoIntegrationTestConfiguration,
} from "../../scripts/mongodb-test-configuration.mjs";

const packageJsonPath = fileURLToPath(new URL("../../package.json", import.meta.url));
const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));

describe("MongoDB integration-test protection", () => {
  it("keeps npm test limited to unit tests", () => {
    expect(packageJson.scripts.test).toContain("tests/unit");
    expect(packageJson.scripts.test).not.toContain("tests/integration");
  });

  it("disables integration tests without explicit opt-in, even when test variables are present", () => {
    expect(
      getMongoIntegrationTestConfiguration({
        MONGODB_TEST_URI: "mongodb://remote.example:27017/",
        MONGODB_TEST_DB: "birthday_party_test",
      }),
    ).toEqual({ enabled: false });
  });

  it("accepts only the approved local Compose endpoint and a test-prefixed database", () => {
    expect(
      getMongoIntegrationTestConfiguration({
        RUN_MONGODB_INTEGRATION_TESTS: "true",
        MONGODB_TEST_URI: APPROVED_MONGODB_TEST_URI,
        MONGODB_TEST_DB: "birthday_party_test_ci",
      }),
    ).toEqual({
      enabled: true,
      uri: APPROVED_MONGODB_TEST_URI,
      databaseName: "birthday_party_test_ci",
    });
  });

  it.each([
    "mongodb://cluster.example.mongodb.net/?retryWrites=true",
    "mongodb://127.0.0.1:27018/?directConnection=true",
    "mongodb://localhost:27017/?directConnection=true",
    "mongodb://localhost:27019/?directConnection=true",
    "mongodb+srv://localhost/?directConnection=true",
  ])("rejects an unapproved URI: %s", (uri) => {
    expect(() =>
      getMongoIntegrationTestConfiguration({
        RUN_MONGODB_INTEGRATION_TESTS: "true",
        MONGODB_TEST_URI: uri,
        MONGODB_TEST_DB: "birthday_party_test",
      }),
    ).toThrow("MONGODB_TEST_URI must exactly match the local Compose endpoint");
  });

  it.each([undefined, "", "birthday_party_dev", "birthday_party_test;admin"])(
    "rejects a missing or invalid test database name: %s",
    (databaseName) => {
      expect(() =>
        getMongoIntegrationTestConfiguration({
          RUN_MONGODB_INTEGRATION_TESTS: "true",
          MONGODB_TEST_URI: APPROVED_MONGODB_TEST_URI,
          MONGODB_TEST_DB: databaseName,
        }),
      ).toThrow("MONGODB_TEST_DB must be");
    },
  );

  it("rejects an enabled run with a missing test URI", () => {
    expect(() =>
      getMongoIntegrationTestConfiguration({
        RUN_MONGODB_INTEGRATION_TESTS: "true",
        MONGODB_TEST_DB: "birthday_party_test",
      }),
    ).toThrow("MONGODB_TEST_URI must exactly match");
  });
});
