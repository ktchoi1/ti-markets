export const MONEY_SCALE = 1_000_000;

export type SettledCost = {
  chargedCost: number;
  walletDelta: number;
};

/**
 * Buys round charges up and sales round proceeds down to six decimals. This
 * prevents rounding from manufacturing play money at the market maker's expense.
 */
export function settleLmsrCost(rawCost: number): SettledCost {
  if (!Number.isFinite(rawCost)) throw new Error("Cannot settle a non-finite cost.");
  if (rawCost >= 0) {
    const chargedCost = Math.ceil((rawCost - Number.EPSILON) * MONEY_SCALE) / MONEY_SCALE;
    return { chargedCost, walletDelta: -chargedCost };
  }
  const proceeds = Math.floor((-rawCost + Number.EPSILON) * MONEY_SCALE) / MONEY_SCALE;
  return { chargedCost: -proceeds, walletDelta: proceeds };
}
