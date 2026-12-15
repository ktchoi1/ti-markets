import Link from "next/link";
import { AppShell } from "@/components/app-shell";
import { requireConsentedUser } from "@/lib/auth/guards";
import { formatCloseLabel, formatSignedTi, formatTi } from "@/lib/markets/format";
import { getPortfolioPage } from "@/lib/markets/service";
import { SITE_TIME_ZONE } from "@/lib/time";

export const dynamic = "force-dynamic";

const TABS = [
  { id: "open", label: "Open positions" },
  { id: "created", label: "Created by you" },
  { id: "history", label: "Trade history" },
  { id: "resolved", label: "Resolved" },
] as const;

type Tab = (typeof TABS)[number]["id"];

function parseTab(value: string | undefined): Tab {
  return TABS.some((tab) => tab.id === value) ? value as Tab : "open";
}

export default async function PortfolioPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await requireConsentedUser();
  const { tab: rawTab } = await searchParams;
  const tab = parseTab(rawTab);
  const portfolio = await getPortfolioPage(user.id);
  const memberSince = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: SITE_TIME_ZONE }).format(portfolio.memberSince);

  return (
    <AppShell user={user} section="portfolio" showSearch={false}>
      <div className="portfolio">
        <div className="portfolio-hero">
          <div>
            <p className="portfolio-meta">{portfolio.displayName} · Member since {memberSince}</p>
            <h1>Portfolio</h1>
          </div>
          <p className="portfolio-rank">Rank #{portfolio.rank} of {portfolio.traderCount || 1}</p>
        </div>

        <section className="portfolio-stats" aria-label="Portfolio summary">
          <div>
            <span>Balance</span>
            <strong>{formatTi(portfolio.balance, 2)}</strong>
          </div>
          <div>
            <span>In positions</span>
            <strong>{formatTi(portfolio.positionsValue, 2)}</strong>
          </div>
          <div>
            <span>Total value</span>
            <strong>{formatTi(portfolio.totalValue, 2)}</strong>
          </div>
          <div>
            <span>Resolved P/L</span>
            <strong className={portfolio.pnl < 0 ? "down" : "up"}>{formatSignedTi(portfolio.pnl, 2)}</strong>
          </div>
        </section>

        <nav className="portfolio-tabs" aria-label="Portfolio views">
          {TABS.map((item) => (
            <Link key={item.id} href={item.id === "open" ? "/portfolio" : `/portfolio?tab=${item.id}`} aria-current={tab === item.id ? "page" : undefined}>{item.label}</Link>
          ))}
        </nav>

        {tab === "open" && (
          <PortfolioTable
            empty="No open positions."
            rows={portfolio.openPositions.map((position) => ({
              href: `/markets/${position.marketId}`,
              title: position.question,
              subtitle: `${position.outcomeLabel} · ${formatCloseLabel(position.tradingClosesAt)}`,
              shares: trimShares(position.shares),
              avg: formatTi(position.avgPrice, 2),
              value: formatTi(position.value, 2),
              pnl: formatSignedTi(position.pnl, 2),
              down: position.pnl < 0,
            }))}
          />
        )}

        {tab === "created" && (
          <PortfolioTable
            empty="You have not created any markets."
            headers={["Market", "Chance", "Volume", "Status", "Closes"]}
            rows={portfolio.createdMarkets.map((market) => ({
              href: `/markets/${market.id}`,
              title: market.question,
              subtitle: market.leadLabel,
              shares: `${Math.round(market.leadPrice * 100)}%`,
              avg: formatTi(market.volume),
              value: market.status,
              pnl: formatCloseLabel(market.tradingClosesAt).replace(/^closes /, ""),
              down: false,
            }))}
          />
        )}

        {tab === "history" && (
          <PortfolioTable
            empty="No trades yet."
            headers={["Market", "Side", "Shares", "Cash", "When"]}
            rows={portfolio.tradeHistory.map((trade) => ({
              href: `/markets/${trade.marketId}`,
              title: trade.question,
              subtitle: trade.outcomeLabel,
              shares: trade.signedShares > 0 ? "Buy" : "Sell",
              avg: Math.abs(trade.signedShares).toFixed(1),
              value: formatTi(Math.abs(trade.walletDelta), 2),
              // Trade times recorded for resolved and cancelled (voided) markets are unreliable, so they are not shown.
              pnl: trade.marketStatus === "resolved" || trade.marketStatus === "voided" ? "—" : ago(trade.occurredAt),
              down: false,
            }))}
          />
        )}

        {tab === "resolved" && (
          <PortfolioTable
            empty="No resolved positions yet."
            rows={portfolio.resolvedPositions.map((position) => ({
              href: `/markets/${position.marketId}`,
              title: position.question,
              subtitle: `${position.outcomeLabel} · resolved`,
              shares: "0",
              avg: formatTi(position.avgPrice, 2),
              value: formatTi(0, 2),
              pnl: formatSignedTi(position.pnl, 2),
              down: position.pnl < 0,
            }))}
          />
        )}
      </div>
    </AppShell>
  );
}

function PortfolioTable({
  rows,
  empty,
  headers = ["Market", "Shares", "Avg price", "Value", "P/L"],
}: {
  empty: string;
  headers?: string[];
  rows: Array<{ href: string; title: string; subtitle: string; shares: string; avg: string; value: string; pnl: string; down: boolean }>;
}) {
  return (
    <div className="portfolio-board" role="table" aria-label={headers[0]}>
      <div className="portfolio-board-head" role="row">
        {headers.map((header) => <span role="columnheader" key={header}>{header}</span>)}
      </div>
      {rows.length ? rows.map((row) => (
        <Link className="portfolio-board-row" role="row" key={`${row.href}-${row.title}-${row.subtitle}-${row.shares}`} href={row.href}>
          <span role="cell" className="market-cell">
            <span className="market-name">{row.title}</span>
            <span className="market-by">{row.subtitle}</span>
          </span>
          <span role="cell" className="num" data-label={headers[1]}>{row.shares}</span>
          <span role="cell" className="num" data-label={headers[2]}>{row.avg}</span>
          <span role="cell" className="num" data-label={headers[3]}>{row.value}</span>
          <span role="cell" className={row.down ? "num down" : "num up"} data-label={headers[4]}>{row.pnl}</span>
        </Link>
      )) : <p className="board-empty">{empty}</p>}
    </div>
  );
}

function trimShares(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function ago(date: Date): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}
