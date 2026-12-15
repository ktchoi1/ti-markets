// Import the shared connection module directly. The Netlify scheduled function
// bundles this file outside Next.js, so it cannot depend on `server-only`.
import { database, numeric } from "@/lib/db/connection";
import { prices } from "@/lib/lmsr";

export async function captureDueSnapshots(): Promise<{ captured: number; closed: number }> {
  const configuredLead = Number(process.env.SNAPSHOT_LEAD_MINUTES ?? 60);
  const leadMinutes = Number.isFinite(configuredLead) && configuredLead > 0 ? Math.floor(configuredLead) : 60;
  const sql = database();
  return sql.begin(async (tx) => {
    const markets = await tx<{
      id: string; status: string; closesAt: Date; liquidity: string; conditionVersion: number; databaseNow: Date;
    }[]>`
      select id, status, trading_closes_at as "closesAt", liquidity_parameter as liquidity,
        current_condition_version as "conditionVersion", now() as "databaseNow"
      from markets
      where status = 'open' and trading_closes_at - make_interval(mins => ${leadMinutes}) <= now()
      order by trading_closes_at asc limit 100 for update skip locked
    `;
    let captured = 0;
    let closed = 0;
    for (const market of markets) {
      const outcomes = await tx<{ quantity: string }[]>`
        select quantity from market_outcomes where market_id = ${market.id} order by display_order
      `;
      const quantities = outcomes.map(({ quantity }) => numeric(quantity));
      const priceVector = prices(quantities, numeric(market.liquidity));
      const isClosed = market.databaseNow >= market.closesAt;
      const kind = isClosed ? "close" : "pre_close";
      const intendedAt = isClosed
        ? market.closesAt
        : new Date(market.closesAt.getTime() - leadMinutes * 60_000);
      const inserted = await tx`
        insert into market_price_snapshots (
          market_id, snapshot_kind, intended_at, quantities, prices, condition_version
        ) values (
          ${market.id}, ${kind}, ${intendedAt}, ${tx.json(quantities)}, ${tx.json(priceVector)}, ${market.conditionVersion}
        ) on conflict (market_id, snapshot_kind, intended_at) do nothing
        returning id
      `;
      if (inserted.length) {
        captured += 1;
        await tx`
          insert into research_events (event_type, market_id, condition_version, payload)
          values ('market.price_snapshot', ${market.id}, ${market.conditionVersion}, ${tx.json({ kind, intendedAt, prices: priceVector })})
        `;
      }
      if (isClosed) {
        await tx`update markets set status = 'closed' where id = ${market.id} and status = 'open'`;
        await tx`
          insert into research_events (event_type, market_id, condition_version, payload)
          values ('market.closed', ${market.id}, ${market.conditionVersion}, ${tx.json({ closedAt: market.databaseNow })})
        `;
        closed += 1;
      }
    }
    return { captured, closed };
  });
}
