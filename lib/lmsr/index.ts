/** Pure LMSR math. No database, framework, or currency dependencies. */

export class LmsrInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LmsrInputError";
  }
}

const MAX_INVERSE_ITERATIONS = 160;
const INVERSE_RELATIVE_TOLERANCE = 1e-11;

function assertMarket(quantities: readonly number[], liquidity: number): void {
  if (!Number.isFinite(liquidity) || liquidity <= 0) {
    throw new LmsrInputError("Liquidity must be a positive finite number.");
  }
  if (quantities.length < 2 || quantities.some((quantity) => !Number.isFinite(quantity))) {
    throw new LmsrInputError("An LMSR market needs at least two finite quantities.");
  }
}

function assertOutcomeIndex(quantities: readonly number[], outcomeIndex: number): void {
  if (!Number.isInteger(outcomeIndex) || outcomeIndex < 0 || outcomeIndex >= quantities.length) {
    throw new LmsrInputError("Outcome index is outside the market.");
  }
}

/** Numerically stable log(sum(exp(values))). */
export function logSumExp(values: readonly number[]): number {
  if (values.length === 0 || values.some((value) => Number.isNaN(value))) {
    throw new LmsrInputError("logSumExp requires one or more numeric values.");
  }
  const maximum = Math.max(...values);
  if (maximum === Number.POSITIVE_INFINITY) return maximum;
  if (maximum === Number.NEGATIVE_INFINITY) return maximum;
  return maximum + Math.log(values.reduce((sum, value) => sum + Math.exp(value - maximum), 0));
}

function scaledQuantities(quantities: readonly number[], liquidity: number): number[] {
  assertMarket(quantities, liquidity);
  const scaled = quantities.map((quantity) => quantity / liquidity);
  if (scaled.some((value) => !Number.isFinite(value))) {
    throw new LmsrInputError("Quantity is too large relative to liquidity.");
  }
  return scaled;
}

export function cost(quantities: readonly number[], liquidity: number): number {
  assertMarket(quantities, liquidity);
  const maximum = Math.max(...quantities);
  return maximum + liquidity * Math.log(
    quantities.reduce((sum, quantity) => sum + Math.exp((quantity - maximum) / liquidity), 0),
  );
}

export function prices(quantities: readonly number[], liquidity: number): number[] {
  assertMarket(quantities, liquidity);
  const maximum = Math.max(...quantities);
  const weights = quantities.map((quantity) => Math.exp((quantity - maximum) / liquidity));
  const denominator = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => weight / denominator);
}

function logAddExp(left: number, right: number): number {
  if (left === Number.NEGATIVE_INFINITY) return right;
  if (right === Number.NEGATIVE_INFINITY) return left;
  const maximum = Math.max(left, right);
  return maximum + Math.log(Math.exp(left - maximum) + Math.exp(right - maximum));
}

function logOneMinusExp(nonPositive: number): number {
  if (nonPositive > 0) throw new LmsrInputError("Expected a non-positive logarithm.");
  if (nonPositive === 0) return Number.NEGATIVE_INFINITY;
  // This split avoids cancellation both near zero and far from it.
  return nonPositive < -Math.LN2
    ? Math.log1p(-Math.exp(nonPositive))
    : Math.log(-Math.expm1(nonPositive));
}

export type ShareTradeQuote = {
  shareDelta: number;
  cost: number;
  beforePrices: number[];
  afterPrices: number[];
  afterQuantities: number[];
};

/**
 * Returns LMSR cost for a single-outcome share change. Positive cost means the
 * trader pays the market maker; negative cost means the trader receives funds.
 */
export function quoteShareTrade(
  quantities: readonly number[],
  outcomeIndex: number,
  shareDelta: number,
  liquidity: number,
): ShareTradeQuote {
  const scaled = scaledQuantities(quantities, liquidity);
  assertOutcomeIndex(quantities, outcomeIndex);
  if (!Number.isFinite(shareDelta) || shareDelta === 0) {
    throw new LmsrInputError("Share change must be finite and nonzero.");
  }

  const beforePrices = prices(quantities, liquidity);
  const outcomeLogPrice = Math.log(beforePrices[outcomeIndex]);
  const otherLogPrice = logOneMinusExp(Math.min(0, outcomeLogPrice));
  const logCostRatio = logAddExp(
    outcomeLogPrice + shareDelta / liquidity,
    otherLogPrice,
  );
  const tradeCost = liquidity * logCostRatio;
  const afterQuantities = [...quantities];
  afterQuantities[outcomeIndex] += shareDelta;
  if (!Number.isFinite(afterQuantities[outcomeIndex]) || !Number.isFinite(tradeCost)) {
    throw new LmsrInputError("Trade is outside the supported numeric range.");
  }

  return {
    shareDelta,
    cost: tradeCost,
    beforePrices,
    afterPrices: prices(afterQuantities, liquidity),
    afterQuantities,
  };
}

/** Finds the positive share amount whose LMSR cost equals the requested spend. */
export function sharesForBudget(
  quantities: readonly number[],
  outcomeIndex: number,
  spend: number,
  liquidity: number,
): number {
  assertMarket(quantities, liquidity);
  assertOutcomeIndex(quantities, outcomeIndex);
  if (!Number.isFinite(spend) || spend <= 0) {
    throw new LmsrInputError("Spend must be a positive finite number.");
  }

  let lower = 0;
  let upper = Math.max(spend, liquidity);
  for (let attempt = 0; attempt < 256; attempt += 1) {
    if (quoteShareTrade(quantities, outcomeIndex, upper, liquidity).cost >= spend) break;
    upper *= 2;
    if (!Number.isFinite(upper)) throw new LmsrInputError("Spend cannot be inverted safely.");
  }

  for (let iteration = 0; iteration < MAX_INVERSE_ITERATIONS; iteration += 1) {
    const middle = lower + (upper - lower) / 2;
    const quotedCost = quoteShareTrade(quantities, outcomeIndex, middle, liquidity).cost;
    if (quotedCost < spend) lower = middle;
    else upper = middle;
    if (upper - lower <= INVERSE_RELATIVE_TOLERANCE * Math.max(1, upper)) break;
  }
  return lower + (upper - lower) / 2;
}

export function maximumSubsidy(outcomeCount: number, liquidity: number): number {
  if (!Number.isInteger(outcomeCount) || outcomeCount < 2) {
    throw new LmsrInputError("Outcome count must be an integer of at least two.");
  }
  if (!Number.isFinite(liquidity) || liquidity <= 0) {
    throw new LmsrInputError("Liquidity must be a positive finite number.");
  }
  return liquidity * Math.log(outcomeCount);
}
