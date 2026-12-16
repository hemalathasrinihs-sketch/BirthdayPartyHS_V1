import { describe, expect, it } from "vitest";
import {
  createEventSchema,
  eventListQuerySchema,
  eventPatchSchema,
  idempotencyKeySchema,
} from "@/modules/events/events.schemas";
import { toEventVenueApiFields, toEventVenueDocumentFields } from "@/modules/events/events.types";

describe("event contracts", () => {
  it("accepts the confirmed event fields and venue API names", () => {
    const event = createEventSchema.parse({
      childName: "Aarav",
      eventDate: "2027-02-14",
      timezone: "Asia/Kolkata",
      theme: "superhero",
      venue: {
        name: "Community Hall",
        contactName: "Venue Manager",
        mapsUrl: "https://maps.google.com/example",
        address: "Coimbatore",
        contactPhone: "+91 1234567890",
      },
    });

    expect(event.venue).toEqual({
      name: "Community Hall",
      contactName: "Venue Manager",
      mapsUrl: "https://maps.google.com/example",
      address: "Coimbatore",
      contactPhone: "+91 1234567890",
    });
  });

  it("accepts only the four stable predefined theme IDs", () => {
    for (const theme of ["superhero", "princess", "jungle_safari", "space_adventure"]) {
      expect(
        createEventSchema.safeParse({
          childName: "Aarav",
          eventDate: "2099-02-14",
          timezone: "Asia/Kolkata",
          theme,
        }).success,
      ).toBe(true);
    }
    expect(
      createEventSchema.safeParse({
        childName: "Aarav",
        eventDate: "2099-02-14",
        timezone: "Asia/Kolkata",
        theme: "My Custom Theme",
      }).success,
    ).toBe(false);
    expect(
      createEventSchema.safeParse({
        childName: "Aarav",
        eventDate: "2099-02-14",
        timezone: "Asia/Kolkata",
        theme: "superhero",
        ownerId: "untrusted-user-id",
      }).success,
    ).toBe(false);
  });

  it("keeps archive-time eligibility out of structural request validation", () => {
    expect(
      createEventSchema.safeParse({
        childName: "Aarav",
        eventDate: "2000-01-01",
        timezone: "Asia/Kolkata",
        theme: "superhero",
      }).success,
    ).toBe(true);
  });

  it("maps venue API and storage field names in both directions", () => {
    const apiVenue = {
      name: "Community Hall",
      contactName: "Venue Manager",
      mapsUrl: "https://maps.google.com/example",
      address: "Coimbatore",
      contactPhone: "+91 1234567890",
    };
    const storedFields = {
      venueName: "Community Hall",
      contactPerson: "Venue Manager",
      directionsUrl: "https://maps.google.com/example",
      address: "Coimbatore",
      contactPhone: "+91 1234567890",
    };

    expect(toEventVenueDocumentFields(apiVenue)).toEqual(storedFields);
    expect(toEventVenueApiFields(storedFields)).toEqual(apiVenue);
  });

  it.each(["2027-02-29", "2027-2-14", "0000-01-01", "not-a-date"])(
    "rejects invalid date-only value %s",
    (eventDate) => {
      expect(
        createEventSchema.safeParse({
          childName: "Aarav",
          eventDate,
          timezone: "Asia/Kolkata",
          theme: "superhero",
        }).success,
      ).toBe(false);
    },
  );

  it("rejects unsupported timezones and unknown server-managed fields", () => {
    expect(
      createEventSchema.safeParse({
        childName: "Aarav",
        eventDate: "2027-02-14",
        timezone: "Mars/Olympus",
        theme: "superhero",
      }).success,
    ).toBe(false);
    expect(
      createEventSchema.safeParse({
        childName: "Aarav",
        eventDate: "2027-02-14",
        timezone: "Asia/Kolkata",
        theme: "superhero",
        status: "ARCHIVED",
      }).success,
    ).toBe(false);
  });

  it("accepts only HTTP or HTTPS venue map URLs", () => {
    expect(
      createEventSchema.safeParse({
        childName: "Aarav",
        eventDate: "2027-02-14",
        timezone: "Asia/Kolkata",
        theme: "superhero",
        venue: { mapsUrl: "javascript:alert(1)" },
      }).success,
    ).toBe(false);
  });

  it("allows only non-empty ordinary fields in event patches", () => {
    expect(eventPatchSchema.safeParse({ theme: "space_adventure" }).success).toBe(true);
    expect(eventPatchSchema.safeParse({ theme: "SPACE" }).success).toBe(false);
    expect(eventPatchSchema.safeParse({}).success).toBe(false);
    expect(eventPatchSchema.safeParse({ status: "DELETED" }).success).toBe(false);
  });

  it("applies page-based event listing defaults and bounds", () => {
    expect(eventListQuerySchema.parse({})).toEqual({ page: 1, limit: 10 });
    expect(eventListQuerySchema.parse({ page: "3", limit: "50" })).toEqual({ page: 3, limit: 50 });
    expect(eventListQuerySchema.safeParse({ page: "0" }).success).toBe(false);
    expect(eventListQuerySchema.safeParse({ limit: "51" }).success).toBe(false);
  });

  it("accepts UUID v4 idempotency keys and rejects other UUID versions", () => {
    expect(idempotencyKeySchema.safeParse("4bcb409a-81b5-47a7-9ae8-6f9ac9b65708").success).toBe(
      true,
    );
    expect(idempotencyKeySchema.safeParse("4bcb409a-81b5-17a7-9ae8-6f9ac9b65708").success).toBe(
      false,
    );
  });
});
