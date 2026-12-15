"use client";

import { useState } from "react";
import { preparePriceSeries, type ChartRange, type PricePoint } from "@/lib/markets/chart";
import { SITE_TIME_ZONE } from "@/lib/time";

const DAY_MS = 86_400_000;

const RANGES: Array<{ id: ChartRange; label: string }> = [
  { id: "1d", label: "1D" },
  { id: "1w", label: "1W" },
  { id: "all", label: "All" },
];

export function PriceChart({ label, points, current, generatedAt, endedAt = null, hideTimes = false }: {
  label: string;
  points: PricePoint[];
  current: number;
  generatedAt: number;
  endedAt?: number | null;
  /** Show only the line and overall change: no time axis, no time-range buttons. */
  hideTimes?: boolean;
}) {
  const [selectedRange, setRange] = useState<ChartRange>("1w");
  const range = hideTimes ? "all" : selectedRange;
  const prepared = preparePriceSeries(points, current, generatedAt, range, endedAt);
  const { series, domainStart, domainEnd, frozen } = prepared;
  const delta = hideTimes ? Math.round((current - series[0].price) * 100) : prepared.delta;
  const width = 858;
  const height = 168;
  const min = Math.min(...series.map((point) => point.price));
  const max = Math.max(...series.map((point) => point.price));
  const flat = max - min < 0.0001;
  const xFor = (time: number) => ((time - domainStart) / (domainEnd - domainStart)) * (width - 2) + 1;
  const yFor = (price: number) => {
    if (flat) return height * 0.42;
    const pad = (max - min) * 0.35;
    return 8 + (1 - (price - (min - pad)) / (max - min + pad * 2)) * (height - 16);
  };
  const line = series.map((point) => `${xFor(point.t).toFixed(1)},${yFor(point.price).toFixed(1)}`).join(" ");
  const fill = `${xFor(series[0].t).toFixed(1)},${height} ${line} ${xFor(series.at(-1)!.t).toFixed(1)},${height}`;
  const guide = yFor(series[0].price);
  const ticks = axisTicks(range, domainStart, domainEnd, frozen);

  return (
    <section className="chart-card">
      <div className="chart-head">
        <div>
          <p>{label} chance</p>
          <div className="chart-chance">
            <strong>{Math.round(current * 100)}%</strong>
            <span className={delta < 0 ? "down" : "up"}>{delta < 0 ? "▼" : "▲"} {Math.abs(delta)} pts {hideTimes ? "since open" : "this week"}</span>
          </div>
        </div>
        {hideTimes ? null : (
          <div className="chart-ranges" role="group" aria-label="Chart range">
            {RANGES.map((item) => (
              <button key={item.id} type="button" aria-pressed={range === item.id} onClick={() => setRange(item.id)}>{item.label}</button>
            ))}
          </div>
        )}
      </div>
      <svg className="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${label} price history`}>
        <line x1="0" x2={width} y1={guide} y2={guide} stroke="#ebece8" strokeDasharray="4 4" />
        <polygon points={fill} fill="#e7f2ec" />
        <polyline points={line} fill="none" stroke="#1d5c40" strokeWidth="2.07" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      {hideTimes ? null : (
        <div className="chart-axis">
          {ticks.map((tick, index) => <span key={`${tick}-${index}`}>{tick}</span>)}
        </div>
      )}
    </section>
  );
}

function axisTicks(range: ChartRange, start: number, end: number, frozen: boolean): string[] {
  const span = end - start;
  return Array.from({ length: 6 }, (_, index) => {
    const time = start + (span * index) / 5;
    if (index === 5 && !frozen) return "Now";
    if (range === "1d" || span <= 2 * DAY_MS) return new Intl.DateTimeFormat("en-US", { hour: "numeric", timeZone: SITE_TIME_ZONE }).format(time);
    if (range === "all" && span > 21 * DAY_MS) {
      return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: SITE_TIME_ZONE }).format(time);
    }
    return new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: SITE_TIME_ZONE }).format(time);
  });
}
