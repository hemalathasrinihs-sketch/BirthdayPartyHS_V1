import { z } from "zod";
import { EVENT_THEME_IDS } from "@/modules/events/event-themes";
import { isDateOnlyString, isIanaTimeZone } from "@/server/time/event-lifecycle";

export const eventIdSchema = z.string().regex(/^[a-f\d]{24}$/i, "Expected a MongoDB ObjectId.");

export const eventDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a date in YYYY-MM-DD format.")
  .refine(isDateOnlyString, "Expected a valid calendar date.");

export const eventTimeZoneSchema = z
  .string()
  .min(1)
  .refine(isIanaTimeZone, "Expected a supported IANA timezone.");

export const eventVenueSchema = z.strictObject({
  name: z.string().trim().min(1).optional(),
  contactName: z.string().trim().min(1).optional(),
  mapsUrl: z.url({ protocol: /^https?$/ }).optional(),
  address: z.string().trim().min(1).optional(),
  contactPhone: z.string().trim().min(1).optional(),
});

export const eventThemeSchema = z.enum(EVENT_THEME_IDS);

export const createEventSchema = z.strictObject({
  childName: z.string().trim().min(1),
  eventDate: eventDateSchema,
  timezone: eventTimeZoneSchema,
  theme: eventThemeSchema,
  venue: eventVenueSchema.optional(),
});

export const eventPatchSchema = z
  .strictObject({
    childName: z.string().trim().min(1).optional(),
    eventDate: eventDateSchema.optional(),
    timezone: eventTimeZoneSchema.optional(),
    theme: eventThemeSchema.optional(),
    venue: eventVenueSchema.partial().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, "At least one event field is required.");

export const eventListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export const idempotencyKeySchema = z.uuid({ version: "v4" });

/** A replay-safe response snapshot that cannot contain token URLs or hashes. */
export const eventCreationResponseSnapshotSchema = z.strictObject({
  event: z.strictObject({
    id: eventIdSchema,
    childName: z.string().min(1),
    eventDate: eventDateSchema,
    timezone: eventTimeZoneSchema,
    theme: eventThemeSchema,
    venue: eventVenueSchema.optional(),
    status: z.literal("ACTIVE"),
  }),
});

export const lifecycleEventResponseSchema = z.strictObject({
  status: z.enum(["ACTIVE", "ARCHIVED", "DELETED"]),
  deletedAt: z.iso.datetime().nullable(),
  purgeAt: z.iso.datetime().nullable(),
});

export const invitationLinkResponseSchema = z.strictObject({
  url: z.url(),
  previousValidUntil: z.iso.datetime().nullable(),
});

export const galleryLinkResponseSchema = z.strictObject({ url: z.url() });
