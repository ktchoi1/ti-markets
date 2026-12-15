import Link from "next/link";
import { AppShell } from "@/components/app-shell";
import { requireAdmin } from "@/lib/auth/guards";
import { database } from "@/lib/db/client";
import { SITE_TIME_ZONE } from "@/lib/time";

export const dynamic = "force-dynamic";

const dateTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: SITE_TIME_ZONE,
});

export default async function AdminPage() {
  const admin = await requireAdmin();
  const sql = database();
  const markets = await sql<{
    id: string; question: string; status: string; firstTradedAt: Date | null;
    version: number; tradingRule: string; tradingClosesAt: Date;
  }[]>`
    select m.id, m.question, m.status, m.first_traded_at as "firstTradedAt",
      m.trading_closes_at as "tradingClosesAt", c.version, c.trading_rule as "tradingRule"
    from markets m join market_condition_versions c
      on c.market_id = m.id and c.version = m.current_condition_version
    where m.status not in ('draft')
    order by m.created_at desc
  `;
  const events = await sql<{ sequenceId: string; eventType: string; occurredAt: Date; marketId: string | null; payload: unknown }[]>`
    select sequence_id::text as "sequenceId", event_type as "eventType", occurred_at as "occurredAt",
      market_id as "marketId", payload from research_events order by sequence_id desc limit 50
  `;

  return (
    <AppShell user={admin} section="admin" showSearch={false}>
      <div className="admin-page">
        <div className="portfolio-hero">
          <div>
            <p className="portfolio-meta">Change trading end times, resolve disputes, cancel & refund</p>
            <h1>Admin</h1>
          </div>
          <p className="portfolio-rank">{markets.length} markets</p>
        </div>

        <section className="admin-section" aria-labelledby="admin-markets">
          <h2 id="admin-markets">Markets</h2>
          <div className="admin-board" role="table" aria-label="Markets">
            <div className="admin-board-head" role="row">
              <span role="columnheader">Market</span>
              <span role="columnheader">Status</span>
              <span role="columnheader">Trading ends</span>
              <span role="columnheader">Version</span>
            </div>
            {markets.length ? markets.map((market) => (
              <Link className="admin-board-row" role="row" key={market.id} href={`/admin/markets/${market.id}`}>
                <span role="cell" className="market-cell">
                  <span className="market-name">{market.question}</span>
                  <span className="market-by">{market.tradingRule}</span>
                </span>
                <span role="cell" className="num">{market.status}</span>
                <span role="cell" className="num">{dateTime.format(market.tradingClosesAt)} ET</span>
                <span role="cell" className="num">v{market.version}</span>
              </Link>
            )) : <p className="board-empty">No markets yet.</p>}
          </div>
        </section>

        <section className="admin-section" aria-labelledby="admin-events">
          <h2 id="admin-events">Latest immutable events</h2>
          <div className="admin-board admin-events" role="table" aria-label="Research events">
            <div className="admin-board-head" role="row">
              <span role="columnheader">#</span>
              <span role="columnheader">Event</span>
              <span role="columnheader">Time</span>
              <span role="columnheader">Payload</span>
            </div>
            {events.length ? events.map((event) => (
              <div className="admin-board-row static" role="row" key={event.sequenceId}>
                <span role="cell" className="num">{event.sequenceId}</span>
                <span role="cell" className="market-name">{event.eventType}</span>
                <span role="cell" className="num">
                  {new Intl.DateTimeFormat("en-US", { dateStyle: "short", timeStyle: "short", timeZone: SITE_TIME_ZONE }).format(event.occurredAt)}
                </span>
                <span role="cell" className="admin-payload"><code>{JSON.stringify(event.payload)}</code></span>
              </div>
            )) : <p className="board-empty">No events yet.</p>}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
