import Link from "next/link";
import type { MarketSummary } from "@/lib/markets/service";
import { SITE_TIME_ZONE } from "@/lib/time";

export function MarketCard({ market }: { market: MarketSummary }) {
  return (
    <Link href={`/markets/${market.id}`} className="card" style={{ padding: 20, display: "grid", gap: 18 }}>
      <div>
        <p className="eyebrow" style={{ margin: 0 }}>{market.status} · {market.tradeCount} trades</p>
        <h2 style={{ fontSize: "1.25rem", lineHeight: 1.3, letterSpacing: "-.02em", margin: "9px 0 0" }}>{market.question}</h2>
      </div>
      <div style={{ display: "grid", gap: 10 }}>
        {market.outcomes.slice(0, 4).map((outcome) => (
          <div className="outcome-row" key={outcome.id}>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 700 }}>{outcome.label}</span>
            <strong style={{ fontSize: "1.18rem" }}>{Math.round(outcome.price * 100)}%</strong>
          </div>
        ))}
      </div>
      <p className="muted" style={{ fontSize: ".82rem", margin: 0 }}>
        Closes {new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: SITE_TIME_ZONE }).format(market.tradingClosesAt)} · by {market.creatorName}
      </p>
    </Link>
  );
}
