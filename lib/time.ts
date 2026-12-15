/**
 * The site runs on Eastern time (Princeton). Servers run on UTC and browsers can be anywhere,
 * so every date shown or typed on the site goes through this time zone explicitly.
 */
export const SITE_TIME_ZONE = "America/New_York";

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function partsInZone(date: Date, timeZone: string): Parts {
  const values: Record<string, number> = {};
  for (const part of new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(date)) {
    if (part.type !== "literal") values[part.type] = Number(part.value);
  }
  return values as Parts;
}

/** Milliseconds the zone is ahead of UTC at this instant (e.g. -5h for EST, -4h for EDT). */
function zoneOffset(date: Date, timeZone: string): number {
  const p = partsInZone(date, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * Reads a `datetime-local` value such as "2026-11-15T23:00" as Eastern wall-clock time.
 * Values that already carry a zone ("Z" or "+05:00") are read as given. Invalid input gives an Invalid Date.
 */
export function parseSiteDateTime(value: string, timeZone = SITE_TIME_ZONE): Date {
  const raw = value.trim();
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) return new Date(raw);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (!match) return new Date(Number.NaN);
  const [, y, mo, d, h, mi, s] = match;
  const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0));
  // Guess with the offset at the wall time, then correct once in case that guess crossed a DST change.
  let instant = wall - zoneOffset(new Date(wall), timeZone);
  instant = wall - zoneOffset(new Date(instant), timeZone);
  return new Date(instant);
}

/** The Eastern wall-clock value for a `datetime-local` input, e.g. "2026-11-15T23:00". */
export function siteDateTimeInputValue(date: Date, timeZone = SITE_TIME_ZONE): string {
  const p = partsInZone(date, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** Calendar day in Eastern time, for grouping (e.g. chat day dividers). */
export function siteDayKey(date: Date, timeZone = SITE_TIME_ZONE): string {
  return siteDateTimeInputValue(date, timeZone).slice(0, 10);
}
