import { spawnSync } from "node:child_process";
import { getMongoIntegrationTestConfiguration } from "./mongodb-test-configuration.mjs";

const configuration = getMongoIntegrationTestConfiguration(process.env);

if (!configuration.enabled) {
  throw new Error(
    "Set RUN_MONGODB_INTEGRATION_TESTS=true to explicitly opt in to integration tests.",
  );
}

const result = spawnSync(
  process.execPath,
  ["node_modules/vitest/vitest.mjs", "run", "tests/integration", "--configLoader", "runner"],
  { stdio: "inherit", env: process.env },
);

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
