const DAY_MS = 24 * 60 * 60 * 1000;

function parseDateOnly(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Invalid event date.");
  const [year, month, day] = value.split("-").map(Number);
  const timestamp = Date.UTC(year, month - 1, day);
  const parsed = new Date(timestamp);
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw new Error("Invalid event date.");
  }
  return timestamp;
}

export function getEventCountdown(eventDate: string, timezone: string, now: Date): string {
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid current time.");
  const localParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(localParts.map((part) => [part.type, part.value]));
  const localToday = `${values.year}-${values.month}-${values.day}`;
  const days = (parseDateOnly(eventDate) - parseDateOnly(localToday)) / DAY_MS;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days > 1) return `In ${days} days`;
  if (days === -1) return "Yesterday";
  return `${Math.abs(days)} days ago`;
}

export function formatEventDate(eventDate: string): string {
  const timestamp = parseDateOnly(eventDate);
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(timestamp));
}

export function formatRecoveryRemaining(purgeAt: Date | null, now: Date): string {
  if (!purgeAt || !Number.isFinite(purgeAt.getTime())) return "Recovery period unavailable";
  const remainingMs = purgeAt.getTime() - now.getTime();
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return "Recovery period ended";
  if (remainingMs < DAY_MS) return "Less than a day left";
  const days = Math.ceil(remainingMs / DAY_MS);
  return `${days} day${days === 1 ? "" : "s"} left`;
}
