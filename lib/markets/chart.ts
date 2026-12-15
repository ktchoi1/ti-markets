export type PricePoint = { t: number; price: number };
export type ChartRange = "1d" | "1w" | "all";

const DAY_MS = 86_400_000;

export function addInitialPricePoint(
  createdAt: number,
  initialPrice: number,
  history: readonly PricePoint[],
): PricePoint[] {
  const earliestHistoryTime = history.reduce(
    (earliest, point) => Number.isFinite(point.t) ? Math.min(earliest, point.t) : earliest,
    Number.POSITIVE_INFINITY,
  );
  // Backfilled/demo trades may predate the stored creation time. Keep the
  // initial probability before the first trade instead of drawing backward.
  const initialTime = Number.isFinite(earliestHistoryTime) && createdAt >= earliestHistoryTime
    ? earliestHistoryTime - 1
    : createdAt;
  return [{ t: initialTime, price: initialPrice }, ...history];
}

export function normalizePricePoints(points: readonly PricePoint[], generatedAt: number): PricePoint[] {
  const ordered = points
    .filter((point) => (
      Number.isFinite(point.t)
      && Number.isFinite(point.price)
      && point.t <= generatedAt
      && point.price >= 0
      && point.price <= 1
    ))
    .sort((left, right) => left.t - right.t);

  const deduplicated: PricePoint[] = [];
  for (const point of ordered) {
    if (deduplicated.at(-1)?.t === point.t) deduplicated[deduplicated.length - 1] = point;
    else deduplicated.push(point);
  }
  return deduplicated;
}

/** Trades recorded after a market has stopped still belong on its chart, inside the open window. */
export function fitPricePointsToEnd(points: readonly PricePoint[], endedAt: number): PricePoint[] {
  if (!Number.isFinite(endedAt)) return [...points];
  const early = points.filter((point) => point.t <= endedAt);
  const late = points.filter((point) => point.t > endedAt);
  if (!late.length) return [...points];
  const windowStart = early.at(-1)?.t ?? endedAt - 1;
  const span = endedAt - windowStart;
  if (!(span > 0)) return [...points];
  const placed = late.map((point, index) => ({
    price: point.price,
    t: windowStart + ((index + 1) / (late.length + 1)) * span,
  }));
  return [...early, ...placed];
}

export function preparePriceSeries(
  points: readonly PricePoint[],
  current: number,
  generatedAt: number,
  range: ChartRange,
  endedAt?: number | null,
) {
  if (!Number.isFinite(generatedAt)) throw new Error("Chart generation time must be finite.");
  const safeCurrent = Number.isFinite(current) ? Math.min(1, Math.max(0, current)) : 0;
  const frozen = endedAt != null && Number.isFinite(endedAt) && endedAt <= generatedAt;
  const asOf = frozen ? endedAt : generatedAt;
  const ordered = normalizePricePoints(fitPricePointsToEnd(normalizePricePoints(points, generatedAt), asOf), generatedAt);
  const earliest = ordered[0]?.t ?? asOf - DAY_MS;
  const requestedStart = range === "1d"
    ? asOf - DAY_MS
    : range === "1w"
      ? asOf - 7 * DAY_MS
      : earliest;
  // A finished market starts at its first price, so a short trading window is not a flat week.
  const domainStart = Math.min(frozen ? Math.max(requestedStart, earliest) : requestedStart, asOf - 1);
  const domainEnd = asOf;

  let opening = ordered[0]?.price ?? safeCurrent;
  for (const point of ordered) {
    if (point.t > domainStart) break;
    opening = point.price;
  }
  const series = [
    { t: domainStart, price: opening },
    ...ordered.filter((point) => point.t > domainStart && point.t < domainEnd),
    { t: domainEnd, price: safeCurrent },
  ];

  const weekBoundary = asOf - 7 * DAY_MS;
  let weekBaseline = ordered[0]?.price ?? safeCurrent;
  for (const point of ordered) {
    if (point.t > weekBoundary) break;
    weekBaseline = point.price;
  }

  return {
    ordered,
    series,
    domainStart,
    domainEnd,
    frozen,
    delta: Math.round((safeCurrent - weekBaseline) * 100),
  };
}
