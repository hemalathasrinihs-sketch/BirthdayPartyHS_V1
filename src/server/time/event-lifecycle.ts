const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const HALF_HOUR_MS = 30 * 60 * 1000;
const SEARCH_RADIUS_MS = 72 * 60 * 60 * 1000;

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function civilTimeValue(parts: ZonedParts): number {
  const date = new Date(0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  date.setUTCHours(parts.hour, parts.minute, parts.second, 0);
  return date.getTime();
}

function parseDateOnly(value: string): { year: number; month: number; day: number } | null {
  const match = DATE_ONLY_PATTERN.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return null;

  const candidate = new Date(0);
  candidate.setUTCFullYear(year, month - 1, day);
  candidate.setUTCHours(0, 0, 0, 0);
  if (candidate.toISOString().slice(0, 10) !== value) return null;

  return { year, month, day };
}

export function isDateOnlyString(value: string): boolean {
  return parseDateOnly(value) !== null;
}

export function isIanaTimeZone(value: string): boolean {
  if (!value || /^[+-]\d{2}(?::?\d{2})?$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(0);
    return true;
  } catch {
    return false;
  }
}

function getFormatter(timezone: string): Intl.DateTimeFormat {
  if (!isIanaTimeZone(timezone)) throw new Error("Unsupported IANA timezone.");
  return new Intl.DateTimeFormat("en-US-u-ca-iso8601-nu-latn", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

function getZonedParts(formatter: Intl.DateTimeFormat, timestamp: number): ZonedParts {
  const values = Object.fromEntries(
    formatter.formatToParts(new Date(timestamp)).map((part) => [part.type, part.value]),
  );
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
  };
}

export function getLocalDate(now: Date, timezone: string): string {
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid current instant.");
  const parts = getZonedParts(getFormatter(timezone), now.getTime());
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(
    parts.day,
  ).padStart(2, "0")}`;
}

export function isFutureEventDate(eventDate: string, timezone: string, now = new Date()): boolean {
  if (!isDateOnlyString(eventDate)) return false;
  return eventDate > getLocalDate(now, timezone);
}

export function assertFutureEventDate(eventDate: string, timezone: string, now = new Date()): void {
  if (!isFutureEventDate(eventDate, timezone, now)) {
    throw new Error("Event date must be in the future in the event timezone.");
  }
}

export function addCalendarDays(dateOnly: string, days: number): string {
  const parsed = parseDateOnly(dateOnly);
  if (!parsed || !Number.isInteger(days)) throw new Error("Invalid date or calendar-day offset.");

  const date = new Date(0);
  date.setUTCFullYear(parsed.year, parsed.month - 1, parsed.day + days);
  date.setUTCHours(0, 0, 0, 0);
  const result = date.toISOString().slice(0, 10);
  if (!isDateOnlyString(result)) throw new Error("Calendar-day calculation is out of range.");
  return result;
}

/**
 * Resolves the first instant at or after a local midnight. Candidate timezone
 * offsets are sampled around the target so DST gaps, overlaps, and skipped
 * local dates can be resolved without assuming the host timezone.
 */
export function getFirstInstantAtOrAfterLocalMidnight(localDate: string, timezone: string): Date {
  const parsed = parseDateOnly(localDate);
  if (!parsed) throw new Error("Invalid local calendar date.");

  const formatter = getFormatter(timezone);
  const target = civilTimeValue({ ...parsed, hour: 0, minute: 0, second: 0 });
  const offsets = new Set<number>();

  for (
    let sample = target - SEARCH_RADIUS_MS;
    sample <= target + SEARCH_RADIUS_MS;
    sample += HALF_HOUR_MS
  ) {
    const instant = Math.floor(sample / 1000) * 1000;
    offsets.add(civilTimeValue(getZonedParts(formatter, instant)) - instant);
  }

  const exactMatches: number[] = [];
  const afterMatches: number[] = [];
  for (const offset of offsets) {
    const candidate = target - offset;
    const localValue = civilTimeValue(getZonedParts(formatter, candidate));
    if (localValue === target) exactMatches.push(candidate);
    else if (localValue > target) afterMatches.push(candidate);
  }

  const resolved = exactMatches.length ? Math.min(...exactMatches) : Math.min(...afterMatches);
  if (!Number.isFinite(resolved))
    throw new Error("Could not resolve local midnight in this timezone.");
  return new Date(resolved);
}

export function getEventArchiveAt(eventDate: string, timezone: string): Date {
  return getFirstInstantAtOrAfterLocalMidnight(addCalendarDays(eventDate, 7), timezone);
}

export function hasReachedArchiveAt(archiveAt: Date, now = new Date()): boolean {
  if (!Number.isFinite(archiveAt.getTime()) || !Number.isFinite(now.getTime())) {
    throw new Error("Invalid lifecycle instant.");
  }
  return now.getTime() >= archiveAt.getTime();
}
