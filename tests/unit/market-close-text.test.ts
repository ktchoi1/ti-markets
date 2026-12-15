import { describe, expect, it } from "vitest";
import { formatCloseLabel, marketCloseText } from "@/lib/markets/format";

// Monday Nov 16, 2026, 4:00 AM UTC.
const now = Date.parse("2026-11-16T04:00:00Z");

function text(status: string, closes: string, creatorName = "alex") {
  return marketCloseText({ status, tradingClosesAt: new Date(closes), creatorName }, now, "UTC");
}

describe("market close text", () => {
  it("shows nothing for resolved and cancelled markets", () => {
    expect(text("resolved", "2026-11-15T23:00:00Z")).toBeNull();
    expect(text("voided", "2026-11-15T23:00:00Z")).toBeNull();
  });

  it("uses the weekday for an open market closing within the week", () => {
    expect(text("open", "2026-11-21T23:00:00Z", "alex")).toBe("Closes Sat 11:00 PM · Created by alex");
  });

  it("adds the date for an open market closing more than six days away", () => {
    expect(text("open", "2026-12-18T12:00:00Z", "alex")).toBe("Closes Fri, Dec 18, 12:00 PM · Created by alex");
  });

  it("shows Eastern time by default", () => {
    // 11:00 PM UTC on Saturday is 6:00 PM in Princeton.
    const market = { status: "open", tradingClosesAt: new Date("2026-11-21T23:00:00Z"), creatorName: "alex" };
    expect(marketCloseText(market, now)).toBe("Closes Sat 6:00 PM · Created by alex");
  });

  it("shows the clock time until the close instant, including the last half hour", () => {
    const closes = new Date("2026-11-19T16:38:00Z");
    expect(formatCloseLabel(closes, Date.parse("2026-11-19T16:36:00Z"))).toBe("closes 11:38 AM");
    expect(formatCloseLabel(closes, Date.parse("2026-11-19T16:38:00Z"))).toBe("closed");
  });

  it("uses the past tense with a date once trading has ended but before resolution", () => {
    expect(text("open", "2026-11-15T23:00:00Z")).toBe("Closed Sun, Nov 15, 11:00 PM · Created by alex");
    expect(text("closed", "2026-11-17T23:00:00Z")).toBe("Closed Tue, Nov 17, 11:00 PM · Created by alex");
    expect(text("disputed", "2026-11-15T23:00:00Z")).toBe("Closed Sun, Nov 15, 11:00 PM · Created by alex");
  });
});
