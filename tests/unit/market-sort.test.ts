import { describe, expect, it } from "vitest";
import { withClosedLast } from "@/lib/markets/sort";

const now = Date.parse("2026-11-16T04:00:00Z");

function market(id: string, status: string, closes: string) {
  return { id, status, tradingClosesAt: new Date(closes) };
}

describe("closed markets sort last", () => {
  it("keeps open markets ahead of closed ones, then uses the given order", () => {
    const rows = [
      market("closed-big", "closed", "2026-11-12T03:00:00Z"),
      market("open-small", "open", "2026-11-20T03:00:00Z"),
      market("ended-open", "open", "2026-11-15T23:00:00Z"),
      market("open-big", "open", "2026-11-19T03:00:00Z"),
    ];
    const sorted = withClosedLast(rows, (left, right) => right.id.localeCompare(left.id), now);
    expect(sorted.map((row) => row.id)).toEqual(["open-small", "open-big", "ended-open", "closed-big"]);
  });
});
