import { SITE_TIME_ZONE } from "@/lib/time";

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function shortName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "Trader";
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

function money(amount: number, digits: number): string {
  return Math.abs(amount).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatBalance(amount: number): string {
  return `TI $ ${money(amount, 2)}`;
}

export function formatTi(amount: number, digits = 0): string {
  return `${amount < 0 ? "-" : ""}TI$ ${money(amount, digits)}`;
}

export function formatSignedTi(amount: number, digits = 2): string {
  if (amount > 0) return `+TI$ ${money(amount, digits)}`;
  if (amount < 0) return `−TI$ ${money(amount, digits)}`;
  return `TI$ ${money(0, digits)}`;
}

const DAY_MS = 86_400_000;

function easternClock(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: SITE_TIME_ZONE,
  }).format(date);
}

/** Short close text. Under a day this is the Eastern clock time, and it says closed only after that time. */
export function formatCloseLabel(date: Date, now = Date.now()): string {
  const remaining = date.getTime() - now;
  if (remaining <= 0) return "closed";
  if (remaining < DAY_MS) return `closes ${easternClock(date)}`;
  if (remaining < 2 * DAY_MS) return "closes in 2d";
  return `closes ${new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: SITE_TIME_ZONE }).format(date)}`;
}

const SIX_DAYS_MS = 6 * 86_400_000;

/**
 * The grey line under a market's status, e.g. "Closes Sun 11:00 PM · Created by alex".
 * Resolved and cancelled (voided) markets get none. A close more than six days away
 * includes its date, so "Fri" is never mistaken for this Friday.
 */
export function marketCloseText(
  market: { status: string; tradingClosesAt: Date; creatorName: string },
  now = Date.now(),
  timeZone: string = SITE_TIME_ZONE,
): string | null {
  if (market.status === "resolved" || market.status === "voided") return null;
  const closesAt = market.tradingClosesAt.getTime();
  const closed = market.status !== "open" || closesAt <= now;
  const withDate = closed || closesAt - now > SIX_DAYS_MS;
  const when = new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    ...(withDate ? { month: "short", day: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(market.tradingClosesAt);
  return `${closed ? "Closed" : "Closes"} ${when} · Created by ${market.creatorName}`;
}
