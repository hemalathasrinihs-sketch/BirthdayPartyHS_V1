import { describe, expect, it } from "vitest";
import { parseServerEnv } from "@/server/config/env";

describe("server environment configuration", () => {
  it("accepts the required local configuration", () => {
    expect(
      parseServerEnv({
        AUTH_SECRET: "test-secret",
        AUTH_GOOGLE_ID: "google-client-id",
        AUTH_GOOGLE_SECRET: "google-client-secret",
        MONGODB_URI: "mongodb://localhost:27017",
        MONGODB_DB: "birthday_party_test",
        APP_BASE_URL: "http://localhost:3000",
      }).MONGODB_DB,
    ).toBe("birthday_party_test");
  });

  it("rejects missing credentials", () => {
    expect(() => parseServerEnv({})).toThrow();
  });
});
