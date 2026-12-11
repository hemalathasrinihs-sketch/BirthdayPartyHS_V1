export type MembershipEmailCompatibilityFinding = {
  type:
    | "malformed_event_id"
    | "malformed_email"
    | "non_normalized_email"
    | "duplicate_normalized_email";
  id?: string;
  ids?: string[];
  eventId?: string;
  email?: string;
};

export function auditMembershipEmailCompatibility(
  records: readonly { _id: unknown; eventId: unknown; email: unknown }[],
): MembershipEmailCompatibilityFinding[];
