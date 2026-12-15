export function tradingHasEnded(market: { status: string; tradingClosesAt: Date }, now = Date.now()): boolean {
  return market.status !== "open" || market.tradingClosesAt.getTime() <= now;
}

/** Open markets stay in their existing order. Markets that have stopped trading follow them. */
export function withClosedLast<T extends { status: string; tradingClosesAt: Date }>(
  rows: T[],
  compare: (left: T, right: T) => number,
  now = Date.now(),
): T[] {
  return [...rows].sort((left, right) => {
    const byState = Number(tradingHasEnded(left, now)) - Number(tradingHasEnded(right, now));
    return byState || compare(left, right);
  });
}
