import "server-only";
import { z } from "zod";
import { database, numeric } from "@/lib/db/client";
import { maximumSubsidy, prices } from "@/lib/lmsr";

const createMarketSchema = z.object({
  question: z.string().trim().min(5).max(280),
  description: z.string().trim().max(2_000).optional(),
  resolutionCriteria: z.string().trim().min(5).max(2_000),
  tradingClosesAt: z.coerce.date(),
  eventStartsAt: z.coerce.date().optional(),
  eventEndsAt: z.coerce.date().optional(),
  /** Internal demo/backfill support; member-created markets always use server time. */
  createdAt: z.coerce.date().optional(),
  liquidityParameter: z.number().finite().min(5).max(10_000),
  outcomes: z.array(z.string().trim().min(1).max(80)).min(2).max(12),
});

export type CreateMarketInput = z.input<typeof createMarketSchema>;

export async function createMarket(creatorId: string, rawInput: CreateMarketInput): Promise<string> {
  const input = createMarketSchema.parse(rawInput);
  if (input.tradingClosesAt <= new Date()) throw new Error("Trading close must be in the future.");
  if (input.eventStartsAt && input.eventEndsAt && input.eventStartsAt > input.eventEndsAt) {
    throw new Error("The event end must be after its start.");
  }
  const normalizedLabels = input.outcomes.map((label) => label.toLocaleLowerCase());
  if (new Set(normalizedLabels).size !== normalizedLabels.length) throw new Error("Outcome labels must be unique.");
  const createdAt = input.createdAt ?? new Date();
  if (createdAt > new Date()) throw new Error("Market creation time cannot be in the future.");

  const sql = database();
  return sql.begin(async (tx) => {
    const questionKey = input.question.trim().replace(/\s+/g, " ").toLocaleLowerCase();
    // A double-click publishes the same question twice. Hold this lock so the second
    // request finds the market the first request just opened.
    await tx`select pg_advisory_xact_lock(hashtext(${creatorId}), hashtext(${questionKey}))`;
    const [existing] = await tx<{ id: string }[]>`
      select id from markets
      where creator_id = ${creatorId}
        and lower(regexp_replace(btrim(question), '\\s+', ' ', 'g')) = ${questionKey}
        and status not in ('draft', 'resolved', 'voided')
      order by created_at asc
      limit 1
    `;
    if (existing) return existing.id;

    const [market] = await tx<{ id: string }[]>`
      insert into markets (
        creator_id, question, description, resolution_criteria, status,
        liquidity_parameter, trading_closes_at, event_starts_at, event_ends_at,
        created_at, published_at
      ) values (
        ${creatorId}, ${input.question}, ${input.description || null}, ${input.resolutionCriteria}, 'open',
        ${input.liquidityParameter}, ${input.tradingClosesAt}, ${input.eventStartsAt ?? null},
        ${input.eventEndsAt ?? null}, ${createdAt}, ${createdAt}
      ) returning id
    `;

    const outcomeIds: string[] = [];
    for (const [displayOrder, label] of input.outcomes.entries()) {
      const semanticTag = input.outcomes.length === 2 && label.toLocaleLowerCase() === "yes" ? "affirmative" : null;
      const [outcome] = await tx<{ id: string }[]>`
        insert into market_outcomes (market_id, label, display_order, semantic_tag, created_at)
        values (${market.id}, ${label}, ${displayOrder}, ${semanticTag}, ${createdAt}) returning id
      `;
      outcomeIds.push(outcome.id);
    }

    const [condition] = await tx<{ id: string }[]>`
      insert into market_condition_versions (
        market_id, version, market_category, experiment_condition, experiment_version,
        trading_rule, disclosure_policy, assignment_method, created_by, effective_at, created_at
      ) values (${market.id}, 1, 'public', 'baseline', 'v1', 'unrestricted', 'named', 'manual', ${creatorId}, ${createdAt}, ${createdAt})
      returning id
    `;
    await tx`update markets set current_condition_version = 1 where id = ${market.id}`;

    const initialPrices = prices(input.outcomes.map(() => 0), input.liquidityParameter);
    await tx`
      insert into market_maker_accounts (market_id, subsidy_limit)
      values (${market.id}, ${maximumSubsidy(input.outcomes.length, input.liquidityParameter)})
    `;
    await tx`
      insert into market_price_snapshots (
        market_id, snapshot_kind, intended_at, quantities, prices, condition_version, captured_at
      ) values (
        ${market.id}, 'creation', null,
        ${tx.json(input.outcomes.map(() => 0))}, ${tx.json(initialPrices)}, 1, ${createdAt}
      )
    `;
    await tx`
      insert into research_events (event_type, actor_user_id, market_id, condition_version, payload, occurred_at)
      values (
        'market.created', ${creatorId}, ${market.id}, 1,
        ${tx.json({
          question: input.question,
          outcomes: outcomeIds.map((id, index) => ({ id, label: input.outcomes[index] })),
          liquidityParameter: input.liquidityParameter,
          conditionId: condition.id,
        })}, ${createdAt}
      )
    `;
    return market.id;
  });
}

export type MarketSummary = {
  id: string;
  question: string;
  status: string;
  tradingClosesAt: Date;
  creatorName: string;
  tradeCount: number;
  outcomes: Array<{ id: string; label: string; price: number }>;
};

export async function listOpenMarkets(): Promise<MarketSummary[]> {
  const sql = database();
  const rows = await sql<{
    id: string; question: string; status: string; tradingClosesAt: Date; creatorName: string;
    tradeCount: string; liquidityParameter: string; outcomeId: string; label: string; quantity: string;
  }[]>`
    select m.id, m.question, m.status, m.trading_closes_at as "tradingClosesAt",
      u.display_name as "creatorName", m.liquidity_parameter as "liquidityParameter",
      o.id as "outcomeId", o.label, o.quantity,
      (select count(*) from trades t where t.market_id = m.id)::text as "tradeCount"
    from markets m
    join users u on u.id = m.creator_id
    join market_outcomes o on o.market_id = m.id
    where m.status in ('open', 'closed', 'pending_resolution', 'disputed')
    order by m.created_at desc, o.display_order
  `;
  const grouped = new Map<string, MarketSummary & { quantities: number[]; b: number }>();
  for (const row of rows) {
    const existing = grouped.get(row.id) ?? {
      id: row.id, question: row.question, status: row.status,
      tradingClosesAt: row.tradingClosesAt, creatorName: row.creatorName,
      tradeCount: Number(row.tradeCount), outcomes: [], quantities: [], b: numeric(row.liquidityParameter),
    };
    existing.outcomes.push({ id: row.outcomeId, label: row.label, price: 0 });
    existing.quantities.push(numeric(row.quantity));
    grouped.set(row.id, existing);
  }
  return [...grouped.values()].map(({ quantities, b, ...market }) => {
    const currentPrices = prices(quantities, b);
    return { ...market, outcomes: market.outcomes.map((outcome, index) => ({ ...outcome, price: currentPrices[index] })) };
  });
}

export async function getMarket(marketId: string, viewerId: string) {
  const sql = database();
  const [market] = await sql<{
    id: string; question: string; description: string | null; resolutionCriteria: string;
    status: string; createdAt: Date; tradingClosesAt: Date; eventStartsAt: Date | null; eventEndsAt: Date | null;
    liquidityParameter: string; creatorName: string; disclosurePolicy: string; tradingRule: string;
    restrictionConfig: Record<string, unknown>; balance: string;
    cashCollected: string; maximumPayoutLiability: string; subsidyUsed: string; subsidyLimit: string;
    resolvedOutcomeId: string | null;
  }[]>`
    select m.id, m.question, m.description, m.resolution_criteria as "resolutionCriteria", m.status,
      m.resolved_outcome_id as "resolvedOutcomeId",
      m.created_at as "createdAt", m.trading_closes_at as "tradingClosesAt", m.event_starts_at as "eventStartsAt",
      m.event_ends_at as "eventEndsAt", m.liquidity_parameter as "liquidityParameter",
      creator.display_name as "creatorName", c.disclosure_policy as "disclosurePolicy",
      c.trading_rule as "tradingRule", c.restriction_config as "restrictionConfig",
      w.available_balance as balance, a.cash_collected as "cashCollected",
      a.maximum_payout_liability as "maximumPayoutLiability", a.subsidy_used as "subsidyUsed",
      a.subsidy_limit as "subsidyLimit"
    from markets m
    join users creator on creator.id = m.creator_id
    join market_condition_versions c on c.market_id = m.id and c.version = m.current_condition_version
    join wallets w on w.user_id = ${viewerId}
    join market_maker_accounts a on a.market_id = m.id
    where m.id = ${marketId}
  `;
  if (!market) return null;
  const outcomes = await sql<{ id: string; label: string; quantity: string; position: string }[]>`
    select o.id, o.label, o.quantity, coalesce(p.share_quantity, 0)::text as position
    from market_outcomes o
    left join positions p on p.outcome_id = o.id and p.user_id = ${viewerId}
    where o.market_id = ${marketId}
    order by o.display_order
  `;
  const history = await sql<{ occurredAt: Date; pricesAfter: unknown }[]>`
    select occurred_at as "occurredAt", prices_after as "pricesAfter"
    from trades where market_id = ${marketId} order by occurred_at asc limit 500
  `;
  const feed = market.disclosurePolicy === "hidden" ? [] : await sql<{
    id: string; traderName: string; outcomeLabel: string; signedShares: string; walletDelta: string; occurredAt: Date;
  }[]>`
    select t.id,
      case when ${market.disclosurePolicy} = 'named' then u.display_name else 'Anonymous trader' end as "traderName",
      o.label as "outcomeLabel", t.signed_shares as "signedShares",
      t.wallet_cash_delta as "walletDelta", t.occurred_at as "occurredAt"
    from trades t join users u on u.id = t.user_id join market_outcomes o on o.id = t.outcome_id
    where t.market_id = ${marketId} order by t.occurred_at desc limit 8
  `;
  const [volume] = await sql<{ volume: string }[]>`
    select coalesce(sum(abs(wallet_cash_delta)), 0)::text as volume from trades where market_id = ${marketId}
  `;
  const [cash] = await sql<{ cashDelta: string }[]>`
    select coalesce(sum(wallet_cash_delta), 0)::text as "cashDelta"
    from trades where market_id = ${marketId} and user_id = ${viewerId}
  `;
  const [settlement] = await sql<{ walletDelta: string | null }[]>`
    select e.wallet_delta as "walletDelta"
    from settlement_runs r
    join resolution_decisions d on d.id = r.decision_id
    left join settlement_entries e on e.settlement_run_id = r.id and e.user_id = ${viewerId}
    where r.market_id = ${marketId}
      and d.id = (
        select id from resolution_decisions
        where market_id = ${marketId}
        order by created_at desc, id desc
        limit 1
      )
    limit 1
  `;
  const currentPrices = prices(outcomes.map((outcome) => numeric(outcome.quantity)), numeric(market.liquidityParameter));
  const cap = market.tradingRule === "position_cap" ? Number(market.restrictionConfig.maxPayoutExposure) : null;
  return {
    ...market,
    liquidityParameter: numeric(market.liquidityParameter), balance: numeric(market.balance),
    volume: numeric(volume.volume),
    viewerCashDelta: numeric(cash.cashDelta),
    paidOut: settlement != null,
    viewerPayout: settlement?.walletDelta != null ? numeric(settlement.walletDelta) : 0,
    maxPosition: cap != null && Number.isFinite(cap) ? cap : null,
    accounting: {
      cashCollected: numeric(market.cashCollected), maximumPayoutLiability: numeric(market.maximumPayoutLiability),
      subsidyUsed: numeric(market.subsidyUsed), subsidyLimit: numeric(market.subsidyLimit),
    },
    outcomes: outcomes.map((outcome, index) => ({
      id: outcome.id, label: outcome.label, quantity: numeric(outcome.quantity),
      position: numeric(outcome.position), price: currentPrices[index],
    })),
    history: history.map((item) => ({
      occurredAt: item.occurredAt,
      pricesAfter: numberArray(item.pricesAfter) ?? [],
    })),
    feed: feed.map((item) => ({
      ...item,
      signedShares: numeric(item.signedShares),
      walletDelta: numeric(item.walletDelta),
    })),
  };
}

export type HomeMarket = {
  id: string;
  question: string;
  status: string;
  createdAt: Date;
  tradingClosesAt: Date;
  creatorName: string;
  volume: number;
  leadLabel: string;
  leadPrice: number;
  sparkline: number[];
};

export type HomePosition = {
  marketId: string;
  outcomeId: string;
  question: string;
  outcomeLabel: string;
  shares: number;
  price: number;
  value: number;
  avgPrice: number;
  pnl: number;
  tradingClosesAt: Date;
  status: string;
};

export type PortfolioTrade = {
  id: string;
  marketId: string;
  question: string;
  outcomeLabel: string;
  signedShares: number;
  walletDelta: number;
  occurredAt: Date;
  marketStatus: string;
};

export type CreatedMarket = {
  id: string;
  question: string;
  status: string;
  tradingClosesAt: Date;
  volume: number;
  leadLabel: string;
  leadPrice: number;
};

export type PortfolioPage = {
  displayName: string;
  memberSince: Date;
  balance: number;
  positionsValue: number;
  totalValue: number;
  pnl: number;
  rank: number;
  traderCount: number;
  openPositions: HomePosition[];
  resolvedPositions: HomePosition[];
  createdMarkets: CreatedMarket[];
  tradeHistory: PortfolioTrade[];
};

export type LeaderboardEntry = {
  userId: string;
  displayName: string;
  pnl: number;
  rank: number;
};

export type LeaderboardPeriod = "week" | "month";

export type LeaderboardRow = {
  userId: string;
  displayName: string;
  trades: number;
  winRate: number | null;
  profit: number;
  rank: number;
};

export type LeaderboardPage = {
  period: LeaderboardPeriod;
  rows: LeaderboardRow[];
  you: LeaderboardRow | null;
};

export type MarketsHome = {
  markets: HomeMarket[];
  balance: number;
  positionsValue: number;
  pnl: number;
  positions: HomePosition[];
  leaderboard: LeaderboardEntry[];
};

function numberArray(value: unknown): number[] | null {
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(parsed)) return null;
    const numbers = parsed.map((item) => Number(item));
    return numbers.every((item) => Number.isFinite(item)) ? numbers : null;
  } catch {
    return null;
  }
}

function downsample(values: number[], max = 20): number[] {
  if (values.length <= max) return values;
  return Array.from({ length: max }, (_, index) => values[Math.round((index * (values.length - 1)) / (max - 1))]);
}

export async function getMarketsHome(userId: string): Promise<MarketsHome> {
  const sql = database();
  // Keep these sequential: production uses a single pooled connection so a
  // Promise.all fan-out can stall the Netlify request until the gateway 504s.
  const rows = await sql<{
    id: string; question: string; status: string; createdAt: Date; tradingClosesAt: Date;
    creatorName: string; liquidityParameter: string; outcomeId: string; label: string; quantity: string;
  }[]>`
    select m.id, m.question, m.status, m.created_at as "createdAt",
      m.trading_closes_at as "tradingClosesAt", u.display_name as "creatorName",
      m.liquidity_parameter as "liquidityParameter",
      o.id as "outcomeId", o.label, o.quantity
    from markets m
    join users u on u.id = m.creator_id
    join market_outcomes o on o.market_id = m.id
    where m.status not in ('draft', 'voided')
    order by m.created_at desc, o.display_order
  `;
  const volumes = await sql<{ marketId: string; volume: string }[]>`
    select market_id as "marketId", sum(abs(wallet_cash_delta))::text as volume
    from trades group by market_id
  `;
  const trades = await sql<{ marketId: string; pricesAfter: unknown }[]>`
    select market_id as "marketId", prices_after as "pricesAfter"
    from trades
    where occurred_at >= now() - interval '7 days'
    order by occurred_at asc
  `;
  const wallets = await sql<{ id: string; displayName: string; balance: string }[]>`
    select u.id, u.display_name as "displayName", w.available_balance as balance
    from users u
    join wallets w on w.user_id = u.id
    where u.status = 'active'
  `;
  const positions = await sql<{ userId: string; marketId: string; outcomeId: string; shares: string }[]>`
    select user_id as "userId", market_id as "marketId", outcome_id as "outcomeId",
      share_quantity as shares
    from positions
    where share_quantity > 0
  `;

  const grouped = new Map<string, {
    id: string; question: string; status: string; createdAt: Date; tradingClosesAt: Date;
    creatorName: string; b: number; outcomes: Array<{ id: string; label: string; quantity: number }>;
  }>();
  for (const row of rows) {
    const existing = grouped.get(row.id) ?? {
      id: row.id, question: row.question, status: row.status, createdAt: row.createdAt,
      tradingClosesAt: row.tradingClosesAt, creatorName: row.creatorName,
      b: numeric(row.liquidityParameter), outcomes: [],
    };
    existing.outcomes.push({ id: row.outcomeId, label: row.label, quantity: numeric(row.quantity) });
    grouped.set(row.id, existing);
  }

  const volumeByMarket = new Map(volumes.map((row) => [row.marketId, numeric(row.volume)]));
  const history = new Map<string, number[][]>();
  for (const trade of trades) {
    const parsed = numberArray(trade.pricesAfter);
    if (!parsed) continue;
    const series = history.get(trade.marketId) ?? [];
    series.push(parsed);
    history.set(trade.marketId, series);
  }

  const priceByOutcome = new Map<string, { marketId: string; outcomeId: string; question: string; label: string; price: number }>();
  const markets: HomeMarket[] = [];
  for (const market of grouped.values()) {
    if (market.outcomes.length < 2) continue;
    const current = prices(market.outcomes.map((outcome) => outcome.quantity), market.b);
    let leadIndex = 0;
    current.forEach((price, index) => {
      if (price > current[leadIndex]) leadIndex = index;
    });
    market.outcomes.forEach((outcome, index) => {
      priceByOutcome.set(outcome.id, {
        marketId: market.id, outcomeId: outcome.id, question: market.question, label: outcome.label, price: current[index],
      });
    });
    const series = (history.get(market.id) ?? [])
      .map((vector) => vector[leadIndex])
      .filter((value) => Number.isFinite(value));
    markets.push({
      id: market.id,
      question: market.question,
      status: market.status,
      createdAt: market.createdAt,
      tradingClosesAt: market.tradingClosesAt,
      creatorName: market.creatorName,
      volume: volumeByMarket.get(market.id) ?? 0,
      leadLabel: market.outcomes[leadIndex].label,
      leadPrice: current[leadIndex],
      sparkline: downsample(series.length ? series : [current[leadIndex], current[leadIndex]]),
    });
  }

  const valueByUser = new Map<string, number>();
  const myPositions: HomePosition[] = [];
  const marketMeta = new Map([...grouped.values()].map((market) => [market.id, market]));
  for (const position of positions) {
    const outcome = priceByOutcome.get(position.outcomeId);
    if (!outcome) continue;
    const shares = numeric(position.shares);
    const value = shares * outcome.price;
    valueByUser.set(position.userId, (valueByUser.get(position.userId) ?? 0) + value);
    if (position.userId === userId) {
      const market = marketMeta.get(outcome.marketId);
      myPositions.push({
        marketId: outcome.marketId,
        outcomeId: outcome.outcomeId,
        question: outcome.question,
        outcomeLabel: outcome.label,
        shares,
        price: outcome.price,
        value,
        avgPrice: outcome.price,
        pnl: 0,
        tradingClosesAt: market?.tradingClosesAt ?? new Date(),
        status: market?.status ?? "open",
      });
    }
  }
  myPositions.sort((a, b) => b.value - a.value);

  const resolvedRows = await resolvedProfitByUser(sql, null);
  const monthStart = periodSince("month");
  const resolvedProfit = new Map<string, number>();
  const monthProfit = new Map<string, number>();
  for (const row of resolvedRows) {
    resolvedProfit.set(row.userId, (resolvedProfit.get(row.userId) ?? 0) + row.profit);
    if (row.resolvedAt >= monthStart) monthProfit.set(row.userId, (monthProfit.get(row.userId) ?? 0) + row.profit);
  }

  const leaderboard = wallets
    .map((wallet) => ({
      userId: wallet.id,
      displayName: wallet.displayName,
      pnl: monthProfit.get(wallet.id) ?? 0,
      rank: 0,
    }))
    .sort((a, b) => b.pnl - a.pnl || a.displayName.localeCompare(b.displayName))
    .map((entry, index) => ({ ...entry, rank: index + 1 }));

  const mine = wallets.find((wallet) => wallet.id === userId);
  const balance = mine ? numeric(mine.balance) : 0;
  const positionsValue = valueByUser.get(userId) ?? 0;
  return {
    markets,
    balance,
    positionsValue,
    pnl: resolvedProfit.get(userId) ?? 0,
    positions: myPositions,
    leaderboard,
  };
}

type ResolvedProfitRow = { userId: string; marketId: string; profit: number; resolvedAt: Date };

/** Net result of resolved markets: what the trader paid, plus the payout (or the winning shares still waiting to be paid). */
async function resolvedProfitByUser(sql: ReturnType<typeof database>, since: Date | null): Promise<ResolvedProfitRow[]> {
  const rows = await sql<{ userId: string; marketId: string; profit: string; resolvedAt: Date }[]>`
    select parts.user_id as "userId", parts.market_id as "marketId",
      sum(parts.amount)::text as profit, max(parts.resolved_at) as "resolvedAt"
    from (
      select t.user_id, t.market_id, t.wallet_cash_delta as amount, resolved.resolved_at
      from trades t
      join (
        select m.id, max(d.created_at) as resolved_at
        from markets m
        join resolution_decisions d on d.market_id = m.id
        where m.status = 'resolved'
        group by m.id
      ) resolved on resolved.id = t.market_id
      union all
      select e.user_id, r.market_id, e.wallet_delta, resolved.resolved_at
      from settlement_entries e
      join settlement_runs r on r.id = e.settlement_run_id
      join (
        select m.id, max(d.created_at) as resolved_at
        from markets m
        join resolution_decisions d on d.market_id = m.id
        where m.status = 'resolved'
        group by m.id
      ) resolved on resolved.id = r.market_id
      union all
      select p.user_id, p.market_id, p.share_quantity, resolved.resolved_at
      from positions p
      join markets m on m.id = p.market_id and m.resolved_outcome_id = p.outcome_id
      join (
        select m.id, max(d.created_at) as resolved_at
        from markets m
        join resolution_decisions d on d.market_id = m.id
        where m.status = 'resolved'
        group by m.id
      ) resolved on resolved.id = p.market_id
      where p.share_quantity > 0
    ) parts
    group by parts.user_id, parts.market_id
  `;
  return rows
    .map((row) => ({ userId: row.userId, marketId: row.marketId, profit: numeric(row.profit), resolvedAt: new Date(row.resolvedAt) }))
    .filter((row) => !since || row.resolvedAt >= since);
}

function averageCost(trades: Array<{ signedShares: number; walletDelta: number }>): { avgPrice: number; cashDelta: number } {
  let shares = 0;
  let cost = 0;
  let cashDelta = 0;
  for (const trade of trades) {
    cashDelta += trade.walletDelta;
    if (trade.signedShares > 0) {
      cost += -trade.walletDelta;
      shares += trade.signedShares;
      continue;
    }
    if (shares <= 0) continue;
    const sold = Math.min(shares, -trade.signedShares);
    cost *= (shares - sold) / shares;
    shares -= sold;
  }
  return { avgPrice: shares > 0 ? cost / shares : 0, cashDelta };
}

export async function getPortfolioPage(userId: string): Promise<PortfolioPage> {
  const home = await getMarketsHome(userId);
  const sql = database();
  const [user] = await sql<{ displayName: string; memberSince: Date }[]>`
    select display_name as "displayName", created_at as "memberSince" from users where id = ${userId}
  `;
  const userTrades = await sql<{
    id: string; marketId: string; question: string; outcomeId: string; outcomeLabel: string;
    signedShares: string; walletDelta: string; occurredAt: Date; status: string; tradingClosesAt: Date;
    resolvedOutcomeId: string | null;
  }[]>`
    select t.id, t.market_id as "marketId", m.question, t.outcome_id as "outcomeId", o.label as "outcomeLabel",
      t.signed_shares as "signedShares", t.wallet_cash_delta as "walletDelta", t.occurred_at as "occurredAt",
      m.status, m.trading_closes_at as "tradingClosesAt", m.resolved_outcome_id as "resolvedOutcomeId"
    from trades t
    join markets m on m.id = t.market_id
    join market_outcomes o on o.id = t.outcome_id
    where t.user_id = ${userId}
    order by t.occurred_at asc
  `;
  const createdRows = await sql<{
    id: string; question: string; status: string; tradingClosesAt: Date;
    liquidityParameter: string; outcomeId: string; label: string; quantity: string;
  }[]>`
    select m.id, m.question, m.status, m.trading_closes_at as "tradingClosesAt",
      m.liquidity_parameter as "liquidityParameter", o.id as "outcomeId", o.label, o.quantity
    from markets m
    join market_outcomes o on o.market_id = m.id
    where m.creator_id = ${userId} and m.status not in ('draft', 'voided')
    order by m.created_at desc, o.display_order
  `;
  const payouts = await sql<{ marketId: string; walletDelta: string }[]>`
    select r.market_id as "marketId", e.wallet_delta as "walletDelta"
    from settlement_entries e join settlement_runs r on r.id = e.settlement_run_id
    where e.user_id = ${userId}
  `;
  const payoutByMarket = new Map(payouts.map((row) => [row.marketId, numeric(row.walletDelta)]));

  const tradesByOutcome = new Map<string, Array<{ signedShares: number; walletDelta: number }>>();
  for (const trade of userTrades) {
    const list = tradesByOutcome.get(trade.outcomeId) ?? [];
    list.push({ signedShares: numeric(trade.signedShares), walletDelta: numeric(trade.walletDelta) });
    tradesByOutcome.set(trade.outcomeId, list);
  }

  const enrich = (position: HomePosition, outcomeId: string): HomePosition => {
    const stats = averageCost(tradesByOutcome.get(outcomeId) ?? []);
    return {
      ...position,
      avgPrice: stats.avgPrice || position.price,
      pnl: position.value + stats.cashDelta,
    };
  };

  const openWithIds = home.positions.map((position) => enrich(position, position.outcomeId));

  const resolvedMap = new Map<string, HomePosition>();
  for (const trade of userTrades) {
    if (trade.status !== "resolved") continue;
    const key = `${trade.marketId}:${trade.outcomeId}`;
    if (resolvedMap.has(key)) continue;
    const stats = averageCost(tradesByOutcome.get(trade.outcomeId) ?? []);
    // A resolved market's payout belongs to its winning outcome's row.
    const payout = trade.outcomeId === trade.resolvedOutcomeId ? payoutByMarket.get(trade.marketId) ?? 0 : 0;
    resolvedMap.set(key, {
      marketId: trade.marketId,
      outcomeId: trade.outcomeId,
      question: trade.question,
      outcomeLabel: trade.outcomeLabel,
      shares: 0,
      price: 0,
      value: 0,
      avgPrice: stats.avgPrice,
      pnl: stats.cashDelta + payout,
      tradingClosesAt: trade.tradingClosesAt,
      status: trade.status,
    });
  }

  const createdGrouped = new Map<string, CreatedMarket & { quantities: number[]; b: number; labels: string[] }>();
  for (const row of createdRows) {
    const existing = createdGrouped.get(row.id) ?? {
      id: row.id, question: row.question, status: row.status, tradingClosesAt: row.tradingClosesAt,
      volume: home.markets.find((market) => market.id === row.id)?.volume ?? 0,
      leadLabel: row.label, leadPrice: 0, quantities: [], b: numeric(row.liquidityParameter), labels: [],
    };
    existing.quantities.push(numeric(row.quantity));
    existing.labels.push(row.label);
    createdGrouped.set(row.id, existing);
  }
  const createdMarkets = [...createdGrouped.values()].map(({ quantities, b, labels, ...market }) => {
    if (quantities.length < 2) return { ...market, leadLabel: labels[0] ?? "—", leadPrice: 0 };
    const current = prices(quantities, b);
    let leadIndex = 0;
    current.forEach((price, index) => { if (price > current[leadIndex]) leadIndex = index; });
    return { ...market, leadLabel: labels[leadIndex], leadPrice: current[leadIndex] };
  });

  const me = home.leaderboard.find((entry) => entry.userId === userId);
  return {
    displayName: user?.displayName ?? "You",
    memberSince: user?.memberSince ?? new Date(),
    balance: home.balance,
    positionsValue: home.positionsValue,
    totalValue: home.balance + home.positionsValue,
    pnl: home.pnl,
    rank: me?.rank ?? home.leaderboard.length,
    traderCount: home.leaderboard.length,
    openPositions: openWithIds,
    resolvedPositions: [...resolvedMap.values()],
    createdMarkets,
    tradeHistory: [...userTrades].reverse().slice(0, 50).map((trade) => ({
      id: trade.id,
      marketId: trade.marketId,
      question: trade.question,
      outcomeLabel: trade.outcomeLabel,
      signedShares: numeric(trade.signedShares),
      walletDelta: numeric(trade.walletDelta),
      occurredAt: trade.occurredAt,
      marketStatus: trade.status,
    })),
  };
}

function periodSince(period: LeaderboardPeriod): Date {
  const since = new Date();
  if (period === "week") since.setDate(since.getDate() - 7);
  else since.setMonth(since.getMonth() - 1);
  return since;
}

export async function getLeaderboardPage(userId: string, period: LeaderboardPeriod = "month"): Promise<LeaderboardPage> {
  const home = await getMarketsHome(userId);
  const sql = database();
  const since = periodSince(period);
  const tradeStats = await sql<{ userId: string; trades: string }[]>`
    select user_id as "userId", count(*)::text as trades
    from trades
    where occurred_at >= ${since.toISOString()}
    group by user_id
  `;
  const resolvedRows = await resolvedProfitByUser(sql, since);
  const tradesByUser = new Map(tradeStats.map((row) => [row.userId, Number(row.trades)]));
  const winsByUser = new Map<string, { wins: number; played: number }>();
  const periodProfit = new Map<string, number>();
  for (const row of resolvedRows) {
    periodProfit.set(row.userId, (periodProfit.get(row.userId) ?? 0) + row.profit);
    const stats = winsByUser.get(row.userId) ?? { wins: 0, played: 0 };
    stats.played += 1;
    if (row.profit > 0) stats.wins += 1;
    winsByUser.set(row.userId, stats);
  }

  const rows = home.leaderboard
    .map((entry) => {
      const win = winsByUser.get(entry.userId);
      const profit = periodProfit.get(entry.userId) ?? 0;
      return {
        userId: entry.userId,
        displayName: entry.displayName,
        trades: tradesByUser.get(entry.userId) ?? 0,
        winRate: win && win.played > 0 ? win.wins / win.played : null,
        profit,
        rank: 0,
      };
    })
    .sort((a, b) => b.profit - a.profit || a.displayName.localeCompare(b.displayName))
    .map((entry, index) => ({ ...entry, rank: index + 1 }));

  return {
    period,
    rows,
    you: rows.find((row) => row.userId === userId) ?? null,
  };
}
