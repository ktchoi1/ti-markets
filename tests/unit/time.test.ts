import { describe, expect, it } from "vitest";
import { parseSiteDateTime, siteDateTimeInputValue, siteDayKey } from "@/lib/time";

describe("Eastern site time", () => {
  it("reads typed times as Eastern standard time in winter", () => {
    expect(parseSiteDateTime("2026-11-15T23:00").toISOString()).toBe("2026-11-16T04:00:00.000Z");
  });

  it("reads typed times as Eastern daylight time in summer", () => {
    expect(parseSiteDateTime("2026-07-04T21:30").toISOString()).toBe("2026-07-05T01:30:00.000Z");
  });

  it("handles both sides of the daylight-saving changes", () => {
    // Clocks fall back at 2:00 AM EDT on Nov 1, 2026 and spring forward on Mar 8, 2026.
    expect(parseSiteDateTime("2026-10-31T23:00").toISOString()).toBe("2026-11-01T03:00:00.000Z");
    expect(parseSiteDateTime("2026-11-01T12:00").toISOString()).toBe("2026-11-01T17:00:00.000Z");
    expect(parseSiteDateTime("2026-03-07T12:00").toISOString()).toBe("2026-03-07T17:00:00.000Z");
    expect(parseSiteDateTime("2026-03-08T12:00").toISOString()).toBe("2026-03-08T16:00:00.000Z");
  });

  it("keeps values that already name a zone, and rejects junk", () => {
    expect(parseSiteDateTime("2026-11-15T23:00:00Z").toISOString()).toBe("2026-11-15T23:00:00.000Z");
    expect(Number.isNaN(parseSiteDateTime("").getTime())).toBe(true);
    expect(Number.isNaN(parseSiteDateTime("next Tuesday").getTime())).toBe(true);
  });

  it("round-trips with the datetime-local value shown in forms", () => {
    for (const typed of ["2026-11-15T23:00", "2026-07-04T09:05", "2026-12-31T00:00"]) {
      expect(siteDateTimeInputValue(parseSiteDateTime(typed))).toBe(typed);
    }
  });

  it("groups by the Eastern calendar day", () => {
    // 11:30 PM Eastern on Nov 15 is already Nov 16 in UTC.
    expect(siteDayKey(new Date("2026-11-16T04:30:00Z"))).toBe("2026-11-15");
  });
});
