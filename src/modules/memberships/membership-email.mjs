import { z } from "zod";

const emailSchema = z.string().trim().toLowerCase().pipe(z.email());

export function normalizeMembershipEmail(value) {
  return emailSchema.parse(value);
}
