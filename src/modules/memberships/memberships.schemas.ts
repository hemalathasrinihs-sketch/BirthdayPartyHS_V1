import { z } from "zod";
import { eventIdSchema } from "@/modules/events/events.schemas";
import { normalizeMembershipEmail as normalizeMembershipEmailValue } from "./membership-email.mjs";

export const normalizedMembershipEmailSchema = z.string().transform((value, context) => {
  try {
    return normalizeMembershipEmailValue(value);
  } catch {
    context.addIssue({ code: "custom", message: "Invalid email address." });
    return z.NEVER;
  }
});

export function normalizeMembershipEmail(email: string): string {
  return normalizeMembershipEmailValue(email);
}

export const inviteCoOrganizerSchema = z.strictObject({
  eventId: eventIdSchema,
  email: normalizedMembershipEmailSchema,
});

export const membershipOperationSchema = z.strictObject({
  eventId: eventIdSchema,
  membershipId: eventIdSchema,
});
