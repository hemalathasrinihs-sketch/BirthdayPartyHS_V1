import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { auditMembershipEmailCompatibility } from "../../../../src/modules/memberships/membership-email-compatibility.mjs";

describe("membership email compatibility audit", () => {
  it("reports malformed email values and invalid event IDs", () => {
    const findings = auditMembershipEmailCompatibility([
      { _id: "bad-email", eventId: new ObjectId(), email: "a@b.c" },
      { _id: "bad-event", eventId: "not-an-object-id", email: "good@example.com" },
    ]);

    expect(findings.map((finding) => finding.type)).toEqual([
      "malformed_email",
      "malformed_event_id",
    ]);
  });

  it("reports non-normalized values and duplicate normalized event/email pairs", () => {
    const eventId = new ObjectId();
    const findings = auditMembershipEmailCompatibility([
      { _id: "first", eventId, email: "person@example.com" },
      { _id: "second", eventId, email: " PERSON@example.com " },
    ]);

    expect(findings.map((finding) => finding.type)).toEqual([
      "non_normalized_email",
      "duplicate_normalized_email",
    ]);
  });

  it("returns no findings for valid normalized email records", () => {
    expect(
      auditMembershipEmailCompatibility([
        { _id: "member", eventId: new ObjectId(), email: "person@example.com" },
      ]),
    ).toEqual([]);
  });
});
