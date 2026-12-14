import { describe, expect, it } from "vitest";
import {
  formatEventDate,
  formatRecoveryRemaining,
  getEventCountdown,
} from "@/modules/events/dashboard-format";

describe("event dashboard date formatting", () => {
  it("counts calendar days in the event timezone rather than the server timezone", () => {
    const now = new Date("2027-01-14T12:00:00.000Z");
    expect(getEventCountdown("2027-01-15", "Asia/Kolkata", now)).toBe("Tomorrow");
    expect(getEventCountdown("2027-01-14", "America/Los_Angeles", now)).toBe("Today");
    expect(getEventCountdown("2027-01-16", "Asia/Kolkata", now)).toBe("In 2 days");
  });

  it("formats date-only event values without shifting the calendar date", () => {
    expect(formatEventDate("2027-01-15")).toBe("January 15, 2027");
    expect(() => formatEventDate("2027-02-30")).toThrow("Invalid event date.");
  });

  it("shows remaining recovery time and identifies an expired window", () => {
    const now = new Date("2027-01-01T00:00:00.000Z");
    expect(formatRecoveryRemaining(new Date("2027-01-01T23:59:59.999Z"), now)).toBe(
      "Less than a day left",
    );
    expect(formatRecoveryRemaining(new Date("2027-01-02T00:00:00.000Z"), now)).toBe("1 day left");
    expect(formatRecoveryRemaining(new Date("2027-01-04T00:00:00.000Z"), now)).toBe("3 days left");
    expect(formatRecoveryRemaining(now, now)).toBe("Recovery period ended");
    expect(formatRecoveryRemaining(null, now)).toBe("Recovery period unavailable");
  });
});
