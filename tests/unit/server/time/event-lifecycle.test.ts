import { describe, expect, it } from "vitest";
import {
  addCalendarDays,
  assertFutureEventDate,
  getEventArchiveAt,
  getFirstInstantAtOrAfterLocalMidnight,
  getLocalDate,
  hasReachedArchiveAt,
  isDateOnlyString,
  isFutureEventDate,
  isIanaTimeZone,
} from "@/server/time/event-lifecycle";

describe("event lifecycle time calculations", () => {
  it("validates date-only strings and IANA timezones", () => {
    expect(isDateOnlyString("2028-02-29")).toBe(true);
    expect(isDateOnlyString("2027-02-29")).toBe(false);
    expect(isIanaTimeZone("Asia/Kolkata")).toBe(true);
    expect(isIanaTimeZone("Mars/Olympus")).toBe(false);
    expect(isIanaTimeZone("+05:30")).toBe(false);
  });

  it("adds calendar days across month and leap-year boundaries", () => {
    expect(addCalendarDays("2028-02-27", 2)).toBe("2028-02-29");
    expect(addCalendarDays("2027-12-28", 7)).toBe("2028-01-04");
  });

  it("checks future dates using the event timezone instead of the host timezone", () => {
    const now = new Date("2027-02-13T20:00:00.000Z");
    expect(getLocalDate(now, "Asia/Kolkata")).toBe("2027-02-14");
    expect(isFutureEventDate("2027-02-15", "Asia/Kolkata", now)).toBe(true);
    expect(isFutureEventDate("2027-02-14", "Asia/Kolkata", now)).toBe(false);
    expect(() => assertFutureEventDate("2027-02-14", "Asia/Kolkata", now)).toThrow(
      "Event date must be in the future in the event timezone.",
    );
  });

  it("resolves ordinary event archive instants in the event timezone", () => {
    expect(getEventArchiveAt("2027-02-14", "Asia/Kolkata").toISOString()).toBe(
      "2027-02-20T18:30:00.000Z",
    );
  });

  it("archives at midnight at the start of the seventh day after the event date", () => {
    const archiveAt = getEventArchiveAt("2027-01-15", "Asia/Kolkata");
    expect(getLocalDate(archiveAt, "Asia/Kolkata")).toBe("2027-01-22");
    expect(archiveAt.toISOString()).toBe("2027-01-21T18:30:00.000Z");
  });

  it("chooses the earlier occurrence of an ambiguous local midnight", () => {
    expect(
      getFirstInstantAtOrAfterLocalMidnight("2020-11-01", "America/Havana").toISOString(),
    ).toBe("2020-11-01T04:00:00.000Z");
  });

  it("chooses the first valid instant after a skipped midnight", () => {
    expect(
      getFirstInstantAtOrAfterLocalMidnight("2018-11-04", "America/Sao_Paulo").toISOString(),
    ).toBe("2018-11-04T03:00:00.000Z");
  });

  it("chooses the first instant of the next existing date when a whole date was skipped", () => {
    expect(getFirstInstantAtOrAfterLocalMidnight("2011-12-30", "Pacific/Apia").toISOString()).toBe(
      "2011-12-30T10:00:00.000Z",
    );
  });

  it("applies the archive boundary inclusively", () => {
    const archiveAt = new Date("2027-02-20T18:30:00.000Z");
    expect(hasReachedArchiveAt(archiveAt, new Date("2027-02-20T18:29:59.999Z"))).toBe(false);
    expect(hasReachedArchiveAt(archiveAt, archiveAt)).toBe(true);
  });

  it("treats an invalid archive instant as an invalid lifecycle value", () => {
    expect(() => hasReachedArchiveAt(new Date(Number.NaN), new Date())).toThrow(
      "Invalid lifecycle instant.",
    );
  });
});
