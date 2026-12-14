import { describe, expect, it, vi } from "vitest";
import { parseEventTokenKeyring } from "@/server/config/event-token-keyring";

describe("event token startup configuration", () => {
  it("rejects a missing or malformed keyring at application registration", async () => {
    const originalKeyring = process.env.EVENT_TOKEN_KEYRING;
    const originalActiveVersion = process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION;
    try {
      vi.resetModules();
      process.env.EVENT_TOKEN_KEYRING = "{}";
      process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION = "missing";
      const { register } = await import("@/instrumentation");
      await expect(register()).rejects.toThrow(
        "EVENT_TOKEN_ACTIVE_KEY_VERSION must identify a configured key.",
      );
    } finally {
      if (originalKeyring === undefined) delete process.env.EVENT_TOKEN_KEYRING;
      else process.env.EVENT_TOKEN_KEYRING = originalKeyring;
      if (originalActiveVersion === undefined) delete process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION;
      else process.env.EVENT_TOKEN_ACTIVE_KEY_VERSION = originalActiveVersion;
      vi.resetModules();
    }
  });

  it("accepts valid canonical key material", () => {
    const key = Buffer.alloc(32, 9).toString("base64url");
    expect(parseEventTokenKeyring(JSON.stringify({ v1: key }), "v1").activeKeyVersion).toBe("v1");
  });
});
