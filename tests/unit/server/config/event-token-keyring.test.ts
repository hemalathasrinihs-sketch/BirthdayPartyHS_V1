import { describe, expect, it } from "vitest";
import { parseEventTokenKeyring } from "@/server/config/event-token-keyring";

describe("event token keyring configuration", () => {
  const validKey = Buffer.alloc(32, 23).toString("base64url");

  it("parses versioned 32-byte keys without changing their bytes", () => {
    const keyring = parseEventTokenKeyring(JSON.stringify({ v1: validKey }), "v1");

    expect(keyring.activeKeyVersion).toBe("v1");
    expect(keyring.keys.v1).toEqual(Buffer.alloc(32, 23));
  });

  it.each([
    ["not-json", "v1"],
    ["[]", "v1"],
    [JSON.stringify({ v1: "too-short" }), "v1"],
    [JSON.stringify({ "bad/version": validKey }), "bad/version"],
    [JSON.stringify({ v1: validKey }), "v2"],
  ])("rejects invalid keyring configuration", (serialized, activeVersion) => {
    expect(() => parseEventTokenKeyring(serialized, activeVersion)).toThrow();
  });
});
