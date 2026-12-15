import Link from "next/link";
import { AppShell } from "@/components/app-shell";
import { BalanceCard, LeaderboardCard } from "@/components/home-sidebar";
import { Sparkline } from "@/components/sparkline";
import { requireConsentedUser } from "@/lib/auth/guards";
import { getMarketsHome, type HomeMarket } from "@/lib/markets/service";
import { withClosedLast } from "@/lib/markets/sort";
import { formatTi } from "@/lib/markets/format";
import { SITE_TIME_ZONE } from "@/lib/time";

export const dynamic = "force-dynamic";

const VIEWS = [
  { id: "trending", label: "Trending" },
  { id: "closing", label: "Closing soon" },
  { id: "new", label: "New" },
  { id: "resolved", label: "Resolved" },
] as const;

type MarketView = (typeof VIEWS)[number]["id"];

function parseView(value: string | undefined): MarketView {
  return VIEWS.some((view) => view.id === value) ? value as MarketView : "trending";
}

function viewHref(view: MarketView, query: string): string {
  const params = new URLSearchParams();
  if (view !== "trending") params.set("view", view);
  if (query) params.set("q", query);
  const suffix = params.toString();
  return suffix ? `/markets?${suffix}` : "/markets";
}

function selectMarkets(markets: HomeMarket[], view: MarketView, query: string): HomeMarket[] {
  const needle = query.trim().toLocaleLowerCase();
  let rows = markets.filter((market) => !needle || market.question.toLocaleLowerCase().includes(needle));
  rows = view === "resolved"
    ? rows.filter((market) => market.status === "resolved")
    : rows.filter((market) => market.status !== "resolved");
  if (view === "closing") {
    const now = Date.now();
    rows = rows.filter((market) => market.status === "open" && market.tradingClosesAt.getTime() > now);
    rows.sort((a, b) => a.tradingClosesAt.getTime() - b.tradingClosesAt.getTime());
  } else if (view === "new") {
    rows = withClosedLast(rows, (a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  } else if (view === "resolved") {
    rows.sort((a, b) => b.tradingClosesAt.getTime() - a.tradingClosesAt.getTime());
  } else {
    rows = withClosedLast(rows, (a, b) => b.volume - a.volume || b.createdAt.getTime() - a.createdAt.getTime());
  }
  return rows;
}

function closeLabel(market: HomeMarket, now = Date.now()): { text: string; urgent: boolean } {
  if (market.status === "resolved") return { text: "Done", urgent: false };
  const remaining = market.tradingClosesAt.getTime() - now;
  if (market.status !== "open" || remaining <= 0) return { text: "Closed", urgent: false };
  if (remaining < 86_400_000) {
    return {
      text: new Intl.DateTimeFormat("en-US", {
        hour: "numeric",
        minute: "2-digit",
        timeZone: SITE_TIME_ZONE,
      }).format(market.tradingClosesAt),
      urgent: remaining < 3_600_000,
    };
  }
  return {
    text: new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: SITE_TIME_ZONE }).format(market.tradingClosesAt),
    urgent: false,
  };
}

export default async function MarketsPage({ searchParams }: { searchParams: Promise<{ view?: string; q?: string }> }) {
  const user = await requireConsentedUser();
  const { view: rawView, q } = await searchParams;
  const view = parseView(rawView);
  const query = (q ?? "").trim();
  const home = await getMarketsHome(user.id);
  const markets = selectMarkets(home.markets, view, query);

  return (
    <AppShell user={user} section="markets" query={query} view={view}>
      <div className="frame">
        <div className="home">
          <section>
            <h1 className="page-title">Markets</h1>
            <div className="chips">
              {VIEWS.map((item) => (
                <Link key={item.id} href={viewHref(item.id, query)} aria-current={item.id === view ? "page" : undefined}>{item.label}</Link>
              ))}
            </div>
            <div className="board market-board" role="table" aria-label="Markets">
              <div className="board-head" role="row">
                <span role="columnheader">Market</span>
                <span role="columnheader">Chance</span>
                <span role="columnheader">7 days</span>
                <span role="columnheader">Volume</span>
                <span role="columnheader">Closes</span>
              </div>
              {markets.length ? markets.map((market) => {
                const closes = closeLabel(market);
                return (
                  <Link className="board-row" role="row" key={market.id} href={`/markets/${market.id}`}>
                    <span role="cell" className="market-cell">
                      <span className="market-name">{market.question}</span>
                      <span className="market-by">by {market.creatorName}</span>
                    </span>
                    <span role="cell" className="chance">
                      <strong className="num">{Math.round(market.leadPrice * 100)}%</strong>
                      <small>{market.leadLabel}</small>
                    </span>
                    <span role="cell" className="spark"><Sparkline points={market.sparkline} /></span>
                    <span role="cell" className="volume num">{formatTi(market.volume)}</span>
                    <span role="cell" className={closes.urgent ? "closes urgent" : "closes"}>{closes.text}</span>
                  </Link>
                );
              }) : (
                <p className="board-empty">{query ? "No markets match that search." : "No markets in this view."}</p>
              )}
            </div>
          </section>
          <aside className="side-stack">
            <BalanceCard balance={home.balance} positionsValue={home.positionsValue} pnl={home.pnl} />
            <LeaderboardCard entries={home.leaderboard} userId={user.id} />
          </aside>
        </div>
      </div>
    </AppShell>
  );
}
