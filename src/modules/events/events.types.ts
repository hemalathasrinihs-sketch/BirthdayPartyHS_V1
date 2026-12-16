import type { z } from "zod";
import type {
  createEventSchema,
  eventListQuerySchema,
  eventPatchSchema,
  eventVenueSchema,
} from "@/modules/events/events.schemas";
import type { ObjectId } from "mongodb";

export type EventStatus = "ACTIVE" | "ARCHIVED" | "DELETED";
export type InvitationTokenStatus = "CURRENT" | "PREVIOUS";

export type InvitationTokenDocument = {
  hash: string;
  keyVersion: string;
  tokenVersion: number;
  status: InvitationTokenStatus;
  validUntil?: Date | null;
};

/** Gallery metadata contains only the currently valid token; rotation replaces it. */
export type GalleryTokenDocument = {
  hash: string;
  keyVersion: string;
  tokenVersion: number;
};

export type EventDocument = {
  _id: ObjectId;
  ownerId: ObjectId;
  childName: string;
  eventDate: string;
  timezone: string;
  theme: string;
  venue?: EventVenueDocumentFields;
  status: EventStatus;
  invitationTokens: InvitationTokenDocument[];
  galleryTokens: GalleryTokenDocument[];
  archiveAt?: Date | null;
  archivedAt?: Date | null;
  deletedAt?: Date | null;
  purgeAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** Safe replay snapshot. Token URLs and security metadata are intentionally excluded. */
export type EventCreationResponseSnapshot = {
  event: {
    id: string;
    childName: string;
    eventDate: string;
    timezone: string;
    theme: string;
    venue?: EventVenue;
    status: "ACTIVE";
  };
};

export type EventCreationIdempotencyDocument = {
  _id: ObjectId;
  ownerId: ObjectId;
  keyHash: string;
  requestHash: string;
  eventId: ObjectId;
  responseSnapshot: EventCreationResponseSnapshot;
  createdAt: Date;
  expiresAt: Date;
};

/** Venue shape accepted by the Event API. */
export type EventVenue = z.infer<typeof eventVenueSchema>;

/** Venue fields persisted by the future Event repository; this is only a contract mapper. */
export type EventVenueDocumentFields = {
  venueName?: string;
  contactPerson?: string;
  directionsUrl?: string;
  address?: string;
  contactPhone?: string;
};

export function toEventVenueDocumentFields(venue: EventVenue): EventVenueDocumentFields {
  const fields: EventVenueDocumentFields = {};
  if (venue.name !== undefined) fields.venueName = venue.name;
  if (venue.contactName !== undefined) fields.contactPerson = venue.contactName;
  if (venue.mapsUrl !== undefined) fields.directionsUrl = venue.mapsUrl;
  if (venue.address !== undefined) fields.address = venue.address;
  if (venue.contactPhone !== undefined) fields.contactPhone = venue.contactPhone;
  return fields;
}

export function toEventVenueApiFields(fields: EventVenueDocumentFields): EventVenue {
  const venue: EventVenue = {};
  if (fields.venueName !== undefined) venue.name = fields.venueName;
  if (fields.contactPerson !== undefined) venue.contactName = fields.contactPerson;
  if (fields.directionsUrl !== undefined) venue.mapsUrl = fields.directionsUrl;
  if (fields.address !== undefined) venue.address = fields.address;
  if (fields.contactPhone !== undefined) venue.contactPhone = fields.contactPhone;
  return venue;
}

export type CreateEventInput = z.infer<typeof createEventSchema>;
export type PatchEventInput = z.infer<typeof eventPatchSchema>;
export type EventListQuery = z.infer<typeof eventListQuerySchema>;

export type EventCreationResponse = {
  event: {
    id: string;
    childName: string;
    eventDate: string;
    timezone: string;
    theme: string;
    venue?: EventVenue;
    status: "ACTIVE";
  };
  /** Returned only for the original successful request; raw tokens are never persisted. */
  invitationUrl?: string;
  galleryUrl?: string;
};
