import { describe, expect, it } from "vitest";
import {
  normalizeMembershipEmail,
  normalizedMembershipEmailSchema,
} from "@/modules/memberships/memberships.schemas";

describe("membership email schema", () => {
  it("trims and lowercases email addresses", () => {
    expect(normalizeMembershipEmail("  CO.ORGANIZER@Example.COM ")).toBe(
      "co.organizer@example.com",
    );
  });

  it("rejects malformed email addresses", () => {
    expect(normalizedMembershipEmailSchema.safeParse("a@b.c").success).toBe(false);
  });
});
