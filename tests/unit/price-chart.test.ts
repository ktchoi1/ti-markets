import { describe, expect, it } from "vitest";
import {
  addInitialPricePoint,
  fitPricePointsToEnd,
  normalizePricePoints,
  preparePriceSeries,
} from "@/lib/markets/chart";

const DAY = 86_400_000;
const NOW = 10 * DAY;

describe("price chart series", () => {
  it("sorts unsorted points so SVG x coordinates never run backward", () => {
    const result = preparePriceSeries([
      { t: NOW - DAY, price: 0.8 },
      { t: NOW - 5 * DAY, price: 0.55 },
      { t: NOW - 3 * DAY, price: 0.7 },
    ], 0.84, NOW, "1w");
    for (let index = 1; index < result.series.length; index += 1) {
      expect(result.series[index].t).toBeGreaterThanOrEqual(result.series[index - 1].t);
    }
  });

  it("moves a late creation point immediately before backfilled history", () => {
    const history = [{ t: NOW - 5 * DAY, price: 0.6 }, { t: NOW - DAY, price: 0.8 }];
    const points = addInitialPricePoint(NOW, 0.5, history);
    expect(points[0]).toEqual({ t: history[0].t - 1, price: 0.5 });
  });

  it("deduplicates timestamps using the last value", () => {
    expect(normalizePricePoints([
      { t: 2, price: 0.4 },
      { t: 1, price: 0.3 },
      { t: 2, price: 0.6 },
    ], NOW)).toEqual([{ t: 1, price: 0.3 }, { t: 2, price: 0.6 }]);
  });

  it("drops invalid, out-of-range, and future observations", () => {
    expect(normalizePricePoints([
      { t: NOW - 4, price: 0.4 },
      { t: Number.NaN, price: 0.5 },
      { t: NOW - 3, price: Number.POSITIVE_INFINITY },
      { t: NOW - 2, price: -0.1 },
      { t: NOW - 1, price: 1.1 },
      { t: NOW + 1, price: 0.7 },
    ], NOW)).toEqual([{ t: NOW - 4, price: 0.4 }]);
  });

  it("stops a finished market at the close and keeps later trades in order", () => {
    const close = NOW - 3 * DAY;
    const created = close - 2 * 3_600_000;
    const result = preparePriceSeries([
      { t: created, price: 0.5 },
      { t: NOW - 5 * 3_600_000, price: 0.78 },
      { t: NOW - 2 * 3_600_000, price: 0.35 },
      { t: NOW - 3_600_000, price: 0.71 },
    ], 0.71, NOW, "1w", close);
    expect(result.frozen).toBe(true);
    expect(result.domainEnd).toBe(close);
    expect(result.domainStart).toBe(created);
    expect(result.series.map((point) => point.price)).toEqual([0.5, 0.78, 0.35, 0.71, 0.71]);
    for (let index = 1; index < result.series.length; index += 1) {
      expect(result.series[index].t).toBeGreaterThan(result.series[index - 1].t);
      expect(result.series[index].t).toBeLessThanOrEqual(close);
    }
  });

  it("leaves trades that happened before the close on their own timestamps", () => {
    const close = NOW - DAY;
    const points = [
      { t: close - 10 * DAY, price: 0.4 },
      { t: close - 2 * DAY, price: 0.6 },
      { t: close - DAY / 2, price: 0.8 },
    ];
    expect(fitPricePointsToEnd(points, close)).toEqual(points);
    const result = preparePriceSeries(points, 0.8, NOW, "1w", close);
    expect(result.domainEnd).toBe(close);
    expect(result.domainStart).toBe(close - 7 * DAY);
    expect(result.series[0]).toEqual({ t: close - 7 * DAY, price: 0.4 });
    expect(result.series.map((point) => point.price)).toEqual([0.4, 0.6, 0.8, 0.8]);
  });

  it("uses the earliest ordered point for the All range", () => {
    const result = preparePriceSeries([
      { t: NOW - DAY, price: 0.8 },
      { t: NOW - 6 * DAY, price: 0.5 },
    ], 0.9, NOW, "all");
    expect(result.domainStart).toBe(NOW - 6 * DAY);
    expect(result.series[0]).toEqual({ t: NOW - 6 * DAY, price: 0.5 });
  });
});
