import { describe, expect, it } from "vitest";
import {
  cost,
  maximumSubsidy,
  prices,
  quoteShareTrade,
  sharesForBudget,
} from "@/lib/lmsr";

const close = (actual: number, expected: number, tolerance = 1e-9) => {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
};

describe("LMSR prices", () => {
  it("starts binary and multi-outcome markets at equal prices", () => {
    expect(prices([0, 0], 100)).toEqual([0.5, 0.5]);
    prices([0, 0, 0, 0], 37).forEach((price) => close(price, 0.25));
  });

  it("always produces probabilities in [0, 1] that sum to one", () => {
    const vectors = [[8, -4], [120, 15, -91], [1e6, 999_950, -1e6]];
    for (const vector of vectors) {
      const result = prices(vector, 13);
      result.forEach((price) => {
        expect(price).toBeGreaterThanOrEqual(0);
        expect(price).toBeLessThanOrEqual(1);
      });
      close(result.reduce((sum, price) => sum + price, 0), 1, 1e-12);
    }
  });

  it("is invariant to a common quantity offset", () => {
    const baseline = prices([2, 9, -4], 22);
    const shifted = prices([1_000_002, 1_000_009, 999_996], 22);
    baseline.forEach((price, index) => close(price, shifted[index], 1e-12));
  });
});

describe("LMSR trades", () => {
  it("is path independent when a trade is split", () => {
    const quantities = [12, -3, 7];
    const whole = quoteShareTrade(quantities, 1, 40, 55);
    const first = quoteShareTrade(quantities, 1, 13.25, 55);
    const second = quoteShareTrade(first.afterQuantities, 1, 26.75, 55);
    close(first.cost + second.cost, whole.cost, 1e-10);
    whole.afterQuantities.forEach((quantity, index) => close(quantity, second.afterQuantities[index]));
  });

  it("makes a buy and its exact sale cancel", () => {
    const buy = quoteShareTrade([0, 0], 0, 31.75, 75);
    const sell = quoteShareTrade(buy.afterQuantities, 0, -31.75, 75);
    close(buy.cost + sell.cost, 0, 1e-11);
    sell.afterQuantities.forEach((quantity) => close(quantity, 0));
  });

  it("handles multi-outcome trades", () => {
    const quote = quoteShareTrade([0, 0, 0, 0], 2, 20, 40);
    expect(quote.afterPrices[2]).toBeGreaterThan(0.25);
    close(quote.afterPrices.reduce((sum, price) => sum + price, 0), 1, 1e-12);
    expect(quote.afterPrices[0]).toBeCloseTo(quote.afterPrices[3]);
  });

  it("inverts a requested spend", () => {
    const cases = [
      { quantities: [0, 0], outcome: 0, spend: 1, b: 100 },
      { quantities: [50, -20, 8], outcome: 1, spend: 250, b: 35 },
      { quantities: [1e6, 999_900], outcome: 1, spend: 12.345, b: 20 },
    ];
    for (const item of cases) {
      const shares = sharesForBudget(item.quantities, item.outcome, item.spend, item.b);
      close(quoteShareTrade(item.quantities, item.outcome, shares, item.b).cost, item.spend, 1e-8);
    }
  });

  it("preserves the market maker bounded-loss property", () => {
    const initial = [0, 0, 0];
    const b = 80;
    for (const terminal of [[500, 0, 0], [100, -100, 20], [2_000, -900, -1_100]]) {
      const collected = cost(terminal, b) - cost(initial, b);
      const worstPayout = Math.max(...terminal);
      expect(worstPayout - collected).toBeLessThanOrEqual(maximumSubsidy(3, b) + 1e-9);
    }
  });

  it("stays finite for extreme but supported quantities", () => {
    const quote = quoteShareTrade([1e9, -1e9, 999_999_900], 1, 25, 10);
    expect(Number.isFinite(quote.cost)).toBe(true);
    quote.afterPrices.forEach((price) => expect(Number.isFinite(price)).toBe(true));
  });
});

describe("validation", () => {
  it("rejects malformed markets and trades", () => {
    expect(() => prices([0], 10)).toThrow();
    expect(() => prices([0, 0], 0)).toThrow();
    expect(() => quoteShareTrade([0, 0], 4, 10, 20)).toThrow();
    expect(() => quoteShareTrade([0, 0], 0, 0, 20)).toThrow();
    expect(() => sharesForBudget([0, 0], 0, -1, 20)).toThrow();
  });
});
