import { ObjectId } from "mongodb";
import { normalizeMembershipEmail } from "./membership-email.mjs";

export function auditMembershipEmailCompatibility(records) {
  const findings = [];
  const normalizedKeys = new Map();

  for (const record of records) {
    if (!(record.eventId instanceof ObjectId)) {
      findings.push({ type: "malformed_event_id", id: String(record._id) });
      continue;
    }

    let normalizedEmail;
    try {
      normalizedEmail = normalizeMembershipEmail(record.email);
    } catch {
      findings.push({ type: "malformed_email", id: String(record._id) });
      continue;
    }

    if (record.email !== normalizedEmail) {
      findings.push({
        type: "non_normalized_email",
        id: String(record._id),
        email: record.email,
      });
    }

    const key = `${record.eventId.toHexString()}:${normalizedEmail}`;
    const firstId = normalizedKeys.get(key);
    if (firstId) {
      findings.push({
        type: "duplicate_normalized_email",
        ids: [String(firstId), String(record._id)],
        eventId: String(record.eventId),
        email: normalizedEmail,
      });
    } else {
      normalizedKeys.set(key, record._id);
    }
  }

  return findings;
}
