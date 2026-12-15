import "server-only";
import { randomUUID } from "node:crypto";
import { database, numeric } from "@/lib/db/client";
import { createMarket } from "@/lib/markets/service";
import { executeTrade } from "@/lib/trading/service";

const SEED_MARKER = "demo.figma_seeded";

type DemoUser = {
  email: string;
  displayName: string;
  isAdmin?: boolean;
  targetPnl: number;
  balance?: number;
};

type DemoTrade = {
  trader: string;
  outcome: string;
  kind: "buy_budget" | "buy_shares" | "sell_shares";
  amount: number;
  hoursAgo: number;
};

type DemoMarket = {
  question: string;
  description?: string;
  resolutionCriteria: string;
  creator: string;
  outcomes: string[];
  closesInHours: number;
  liquidityParameter: number;
  trades: DemoTrade[];
};

const USERS: DemoUser[] = [
  { email: "alex@example.test", displayName: "alex", targetPnl: 58.4, balance: 5_000 },
  { email: "jordan@example.test", displayName: "jordan", targetPnl: 58.4, balance: 5_000 },
  { email: "admin@example.test", displayName: "admin", isAdmin: true, targetPnl: 0, balance: 5_000 },
  { email: "morgan@example.test", displayName: "morgan", targetPnl: 412, balance: 8_000 },
  { email: "casey@example.test", displayName: "casey", targetPnl: 305, balance: 8_000 },
  { email: "riley@example.test", displayName: "riley", targetPnl: 268, balance: 8_000 },
  { email: "quinn@example.test", displayName: "quinn", targetPnl: 221, balance: 6_000 },
  { email: "skyler@example.test", displayName: "skyler", targetPnl: 187, balance: 6_000 },
  { email: "jamie@example.test", displayName: "jamie", targetPnl: 164, balance: 6_000 },
  { email: "drew@example.test", displayName: "drew", targetPnl: 121, balance: 5_000 },
  { email: "avery@example.test", displayName: "avery", targetPnl: 95, balance: 5_000 },
];

const MARKETS: DemoMarket[] = [
  {
    question: "Will Morgan go to the gym 5 times this week?",
    description: "Resolves YES if Morgan records 5 or more gym visits Mon–Sun, with a photo of each visit.",
    resolutionCriteria: "Resolves YES if Morgan records 5 or more gym visits Mon–Sun, with a photo of each visit.",
    creator: "skyler",
    outcomes: ["YES", "NO"],
    closesInHours: 24 * ((7 - new Date().getDay() + 7) % 7 || 7) + 8,
    liquidityParameter: 120,
    trades: [
      { trader: "alex", outcome: "YES", kind: "buy_budget", amount: 40, hoursAgo: 120 },
      { trader: "riley", outcome: "NO", kind: "buy_budget", amount: 55, hoursAgo: 108 },
      { trader: "casey", outcome: "YES", kind: "buy_budget", amount: 120, hoursAgo: 96 },
      { trader: "quinn", outcome: "YES", kind: "buy_budget", amount: 15, hoursAgo: 84 },
      { trader: "morgan", outcome: "YES", kind: "buy_budget", amount: 90, hoursAgo: 72 },
      { trader: "drew", outcome: "NO", kind: "buy_budget", amount: 35, hoursAgo: 60 },
      { trader: "avery", outcome: "YES", kind: "buy_budget", amount: 70, hoursAgo: 48 },
      { trader: "jamie", outcome: "YES", kind: "buy_budget", amount: 45, hoursAgo: 36 },
      { trader: "alex", outcome: "YES", kind: "buy_budget", amount: 30, hoursAgo: 24 },
      { trader: "casey", outcome: "YES", kind: "buy_budget", amount: 80, hoursAgo: 12 },
      { trader: "riley", outcome: "NO", kind: "buy_budget", amount: 25, hoursAgo: 0.25 },
      { trader: "jordan", outcome: "YES", kind: "buy_budget", amount: 40, hoursAgo: 0.03 },
    ],
  },
  {
    question: "What's dinner next Thursday?",
    description: "Resolves to the meal served at TI dinner Thursday.",
    resolutionCriteria: "Resolves to the meal actually served at Tiger Inn dinner on Thursday.",
    creator: "jamie",
    outcomes: ["Taco bar", "Sushi", "Pasta", "Other"],
    closesInHours: 24 * ((4 - new Date().getDay() + 7) % 7 || 7) + 18,
    liquidityParameter: 100,
    trades: [
      { trader: "jamie", outcome: "Taco bar", kind: "buy_budget", amount: 80, hoursAgo: 90 },
      { trader: "avery", outcome: "Sushi", kind: "buy_budget", amount: 60, hoursAgo: 70 },
      { trader: "alex", outcome: "Taco bar", kind: "buy_budget", amount: 50, hoursAgo: 50 },
      { trader: "morgan", outcome: "Pasta", kind: "buy_budget", amount: 40, hoursAgo: 30 },
      { trader: "quinn", outcome: "Taco bar", kind: "buy_budget", amount: 70, hoursAgo: 10 },
      { trader: "casey", outcome: "Other", kind: "buy_budget", amount: 25, hoursAgo: 4 },
    ],
  },
  {
    question: "Will Saturday night run past 2am?",
    description: "Resolves YES if Closing Time or house activity continues past 2:00am.",
    resolutionCriteria: "Resolves YES if Saturday Closing Time / house activity continues past 2:00am Eastern.",
    creator: "avery",
    outcomes: ["YES", "NO"],
    closesInHours: 5,
    liquidityParameter: 140,
    trades: [
      { trader: "avery", outcome: "YES", kind: "buy_budget", amount: 100, hoursAgo: 80 },
      { trader: "morgan", outcome: "YES", kind: "buy_budget", amount: 150, hoursAgo: 60 },
      { trader: "alex", outcome: "YES", kind: "buy_budget", amount: 110, hoursAgo: 40 },
      { trader: "drew", outcome: "NO", kind: "buy_budget", amount: 40, hoursAgo: 20 },
      { trader: "riley", outcome: "YES", kind: "buy_budget", amount: 90, hoursAgo: 8 },
      { trader: "casey", outcome: "YES", kind: "buy_budget", amount: 75, hoursAgo: 2 },
    ],
  },
  {
    question: "Who wins the Thursday pong tournament?",
    description: "Resolves to the winning doubles pair.",
    resolutionCriteria: "Resolves to the winning doubles pair of Thursday's pong tournament.",
    creator: "drew",
    outcomes: ["jamie & avery", "morgan & alex", "casey & riley", "Other"],
    closesInHours: 24 * ((4 - new Date().getDay() + 7) % 7 || 7) + 20,
    liquidityParameter: 90,
    trades: [
      { trader: "drew", outcome: "jamie & avery", kind: "buy_budget", amount: 55, hoursAgo: 70 },
      { trader: "morgan", outcome: "morgan & alex", kind: "buy_budget", amount: 80, hoursAgo: 50 },
      { trader: "casey", outcome: "casey & riley", kind: "buy_budget", amount: 65, hoursAgo: 30 },
      { trader: "alex", outcome: "jamie & avery", kind: "buy_budget", amount: 35, hoursAgo: 12 },
      { trader: "quinn", outcome: "Other", kind: "buy_budget", amount: 20, hoursAgo: 3 },
    ],
  },
  {
    question: "Will it rain on Country Night?",
    description: "Resolves YES if measurable rain falls during Country Night hours.",
    resolutionCriteria: "Resolves YES if any measurable precipitation occurs during Country Night (6pm–2am).",
    creator: "alex",
    outcomes: ["YES", "NO"],
    closesInHours: 48,
    liquidityParameter: 110,
    trades: [
      { trader: "alex", outcome: "NO", kind: "buy_budget", amount: 90, hoursAgo: 60 },
      { trader: "jordan", outcome: "NO", kind: "buy_budget", amount: 140, hoursAgo: 40 },
      { trader: "skyler", outcome: "YES", kind: "buy_budget", amount: 30, hoursAgo: 24 },
      { trader: "jamie", outcome: "NO", kind: "buy_budget", amount: 50, hoursAgo: 8 },
    ],
  },
  {
    question: "Who wins the doubles pool tournament?",
    description: "Resolves to the winning doubles pair.",
    resolutionCriteria: "Resolves to the winning doubles pair of the pool tournament.",
    creator: "quinn",
    outcomes: ["morgan & alex", "casey & quinn", "riley & avery", "Other"],
    closesInHours: 24 * ((4 - new Date().getDay() + 7) % 7 || 7) + 22,
    liquidityParameter: 95,
    trades: [
      { trader: "alex", outcome: "morgan & alex", kind: "buy_budget", amount: 150, hoursAgo: 55 },
      { trader: "morgan", outcome: "morgan & alex", kind: "buy_budget", amount: 100, hoursAgo: 35 },
      { trader: "casey", outcome: "casey & quinn", kind: "buy_budget", amount: 70, hoursAgo: 18 },
      { trader: "riley", outcome: "riley & avery", kind: "buy_budget", amount: 45, hoursAgo: 6 },
    ],
  },
];

export type FigmaSeedResult = {
  alreadySeeded: boolean;
  users: number;
  markets: number;
  trades: number;
  marketCount: number;
  nextIndex: number | null;
  nextTradeIndex: number | null;
  phase: "users" | "market" | "balances" | "done";
};

export const FIGMA_SEED_MARKET_COUNT = MARKETS.length;
const TRADES_PER_REQUEST = 4;

async function loadUserIds(): Promise<Map<string, string>> {
  const userIds = new Map<string, string>();
  for (const user of USERS) {
    const id = await ensureUser(user);
    if (!userIds.has(user.displayName)) userIds.set(user.displayName, id);
  }
  return userIds;
}

async function loadUserIdsFromDb(): Promise<Map<string, string>> {
  const sql = database();
  const emails = USERS.map((user) => user.email);
  const rows = await sql<{ email: string; id: string; displayName: string }[]>`
    select i.email::text as email, u.id, u.display_name as "displayName"
    from user_identities i
    join users u on u.id = i.user_id
    where i.email = any(${emails})
  `;
  const byEmail = new Map(rows.map((row) => [row.email.toLocaleLowerCase(), row]));
  const userIds = new Map<string, string>();
  for (const user of USERS) {
    const row = byEmail.get(user.email);
    if (!row) throw new Error(`Missing provisioned user ${user.email}; run phase=users first.`);
    if (!userIds.has(user.displayName)) userIds.set(user.displayName, row.id);
  }
  return userIds;
}

async function ensureUser(user: DemoUser): Promise<string> {
  const sql = database();
  return sql.begin(async (tx) => {
    await tx`
      insert into allowlist_entries (email, expected_display_name, is_admin, enabled)
      values (${user.email}, ${user.displayName}, ${user.isAdmin ?? false}, true)
      on conflict (email) do update
        set expected_display_name = excluded.expected_display_name,
            is_admin = excluded.is_admin,
            enabled = true
    `;
    const [existing] = await tx<{ id: string }[]>`
      select user_id as id from user_identities where email = ${user.email}
    `;
    let userId = existing?.id;
    if (!userId) {
      const [created] = await tx<{ id: string }[]>`
        insert into users (display_name, is_admin)
        values (${user.displayName}, ${user.isAdmin ?? false})
        returning id
      `;
      userId = created.id;
      await tx`insert into user_identities (user_id, email) values (${userId}, ${user.email})`;
      await tx`insert into wallets (user_id, available_balance) values (${userId}, ${user.balance ?? 5_000})`;
      await tx`
        insert into research_events (event_type, actor_user_id, subject_user_id, payload)
        values ('user.provisioned', ${userId}, ${userId}, ${tx.json({ authenticationMode: "figma-demo-seed" })})
      `;
    } else {
      await tx`update users set display_name = ${user.displayName}, is_admin = ${user.isAdmin ?? false} where id = ${userId}`;
      await tx`update wallets set available_balance = ${user.balance ?? 5_000} where user_id = ${userId}`;
    }

    const [document] = await tx<{ version: string; title: string }[]>`
      select version, title from consent_documents where retired_at is null order by active_from desc limit 1
    `;
    if (document) {
      const [hasConsent] = await tx<{ ok: boolean }[]>`
        select exists (
          select 1 from consent_records
          where user_id = ${userId} and document_version = ${document.version} and action = 'accepted'
        ) as ok
      `;
      if (!hasConsent?.ok) {
        await tx`
          insert into consent_records (user_id, document_version, action, policy_snapshot)
          values (${userId}, ${document.version}, 'accepted', ${tx.json({ title: document.title, source: "figma-demo-seed" })})
        `;
      }
    }
    return userId;
  });
}

async function applyLeaderboardBalances(userIds: Map<string, string>): Promise<void> {
  const sql = database();
  const endowment = Number(process.env.STARTING_BALANCE ?? 1000);
  const starting = Number.isFinite(endowment) && endowment >= 0 ? endowment : 1000;
  const { prices } = await import("@/lib/lmsr");

  const positions = await sql<{ userId: string; outcomeId: string; shares: string }[]>`
    select p.user_id as "userId", p.outcome_id as "outcomeId", p.share_quantity as shares
    from positions p
    join markets m on m.id = p.market_id
    where p.share_quantity > 0 and m.status not in ('draft', 'voided')
  `;
  const outcomes = await sql<{ marketId: string; id: string; quantity: string; liquidity: string }[]>`
    select o.market_id as "marketId", o.id, o.quantity, m.liquidity_parameter as liquidity
    from market_outcomes o join markets m on m.id = o.market_id
    where m.status not in ('draft', 'voided')
    order by o.market_id, o.display_order
  `;
  const priceByOutcome = new Map<string, number>();
  const byMarket = new Map<string, Array<{ id: string; quantity: number; liquidity: number }>>();
  for (const outcome of outcomes) {
    const list = byMarket.get(outcome.marketId) ?? [];
    list.push({ id: outcome.id, quantity: numeric(outcome.quantity), liquidity: numeric(outcome.liquidity) });
    byMarket.set(outcome.marketId, list);
  }
  for (const list of byMarket.values()) {
    if (list.length < 2) continue;
    const current = prices(list.map((item) => item.quantity), list[0].liquidity);
    list.forEach((item, index) => priceByOutcome.set(item.id, current[index]));
  }

  const valueByUser = new Map<string, number>();
  for (const position of positions) {
    const price = priceByOutcome.get(position.outcomeId) ?? 0;
    valueByUser.set(position.userId, (valueByUser.get(position.userId) ?? 0) + numeric(position.shares) * price);
  }

  const seen = new Set<string>();
  for (const user of USERS) {
    const userId = userIds.get(user.displayName);
    if (!userId || seen.has(userId)) continue;
    seen.add(userId);
    const positionsValue = valueByUser.get(userId) ?? 0;
    const balance = Math.max(0, starting + user.targetPnl - positionsValue);
    await sql`update wallets set available_balance = ${balance} where user_id = ${userId}`;
  }

  // Keep non-demo leftover accounts from polluting the board with inflated wallets.
  const demoEmails = USERS.map((user) => user.email);
  await sql`
    update wallets w
    set available_balance = ${starting}
    from user_identities i
    where i.user_id = w.user_id
      and not (i.email = any(${demoEmails}))
  `;
}

export async function seedFigmaDemo(options?: {
  force?: boolean;
  phase?: "users" | "market" | "balances" | "all";
  marketIndex?: number;
  tradeIndex?: number;
}): Promise<FigmaSeedResult> {
  const sql = database();
  const phase = options?.phase ?? "all";
  const questions = MARKETS.map((market) => market.question);
  const openSeeded = await sql<{ id: string }[]>`
    select id from markets where question = any(${questions}) and status = 'open'
  `;
  if (openSeeded.length && !options?.force && phase === "all") {
    return {
      alreadySeeded: true,
      users: 0,
      markets: openSeeded.length,
      trades: 0,
      marketCount: MARKETS.length,
      nextIndex: null,
      nextTradeIndex: null,
      phase: "done",
    };
  }
  if (openSeeded.length && options?.force && (phase === "all" || phase === "users")) {
    // Trades/events are append-only, so void prior demo markets instead of deleting them.
    await sql`update markets set status = 'voided' where id = any(${openSeeded.map((row) => row.id)})`;
  }

  if (phase === "users") {
    const userIds = await loadUserIds();
    return {
      alreadySeeded: false,
      users: userIds.size,
      markets: 0,
      trades: 0,
      marketCount: MARKETS.length,
      nextIndex: 0,
      nextTradeIndex: 0,
      phase: "users",
    };
  }

  if (phase === "balances") {
    const userIds = await loadUserIdsFromDb();
    await applyLeaderboardBalances(userIds);
    const actor = userIds.get("admin") ?? [...userIds.values()][0];
    await sql`
      insert into research_events (event_type, actor_user_id, payload)
      values (${SEED_MARKER}, ${actor}, ${sql.json({ markets: MARKETS.length, at: new Date().toISOString() })})
    `;
    return {
      alreadySeeded: false,
      users: userIds.size,
      markets: 0,
      trades: 0,
      marketCount: MARKETS.length,
      nextIndex: null,
      nextTradeIndex: null,
      phase: "balances",
    };
  }

  if (phase === "market") {
    const index = options?.marketIndex ?? 0;
    const tradeIndex = options?.tradeIndex ?? 0;
    if (index < 0 || index >= MARKETS.length) {
      throw new Error(`marketIndex ${index} is out of range for ${MARKETS.length} markets.`);
    }
    const userIds = await loadUserIdsFromDb();
    const result = await seedMarketChunk(userIds, index, tradeIndex);
    return {
      alreadySeeded: false,
      users: userIds.size,
      markets: result.createdMarket ? 1 : 0,
      trades: result.trades,
      marketCount: MARKETS.length,
      nextIndex: result.nextMarketIndex,
      nextTradeIndex: result.nextTradeIndex,
      phase: "market",
    };
  }

  const userIds = await loadUserIds();
  let tradeCount = 0;
  for (let index = 0; index < MARKETS.length; index += 1) {
    let tradeIndex = 0;
    for (;;) {
      const chunk = await seedMarketChunk(userIds, index, tradeIndex);
      tradeCount += chunk.trades;
      if (chunk.nextMarketIndex === index && chunk.nextTradeIndex != null) {
        tradeIndex = chunk.nextTradeIndex;
        continue;
      }
      break;
    }
  }

  await applyLeaderboardBalances(userIds);

  const actor = userIds.get("admin") ?? [...userIds.values()][0];
  await sql`
    insert into research_events (event_type, actor_user_id, payload)
    values (${SEED_MARKER}, ${actor}, ${sql.json({ markets: MARKETS.length, trades: tradeCount, at: new Date().toISOString() })})
  `;

  return {
    alreadySeeded: false,
    users: userIds.size,
    markets: MARKETS.length,
    trades: tradeCount,
    marketCount: MARKETS.length,
    nextIndex: null,
    nextTradeIndex: null,
    phase: "done",
  };
}

async function seedMarketChunk(
  userIds: Map<string, string>,
  index: number,
  tradeIndex: number,
): Promise<{ createdMarket: boolean; trades: number; nextMarketIndex: number | null; nextTradeIndex: number | null }> {
  const sql = database();
  const market = MARKETS[index]!;
  const creatorId = userIds.get(market.creator);
  if (!creatorId) throw new Error(`Missing creator ${market.creator}`);

  const referenceTime = Date.now();
  const closes = new Date(referenceTime + market.closesInHours * 3_600_000);
  const oldestTradeHours = Math.max(0, ...market.trades.map((trade) => trade.hoursAgo));
  const createdAt = new Date(referenceTime - (oldestTradeHours + 1) * 3_600_000);

  let marketId: string | undefined;
  let createdMarket = false;
  if (tradeIndex <= 0) {
    marketId = await createMarket(creatorId, {
      question: market.question,
      description: market.description,
      resolutionCriteria: market.resolutionCriteria,
      tradingClosesAt: closes,
      createdAt,
      liquidityParameter: market.liquidityParameter,
      outcomes: market.outcomes,
    });
    createdMarket = true;
    tradeIndex = 0;
  } else {
    const [existing] = await sql<{ id: string }[]>`
      select id from markets
      where question = ${market.question} and status = 'open'
      order by created_at desc
      limit 1
    `;
    if (!existing) throw new Error(`Missing open market for ${market.question}; restart this market from tradeIndex=0.`);
    marketId = existing.id;
  }

  const outcomes = await sql<{ id: string; label: string }[]>`
    select id, label from market_outcomes where market_id = ${marketId} order by display_order
  `;
  const outcomeId = (label: string) => {
    const match = outcomes.find((outcome) => outcome.label === label);
    if (!match) throw new Error(`Missing outcome ${label} on ${market.question}`);
    return match.id;
  };

  const slice = market.trades.slice(tradeIndex, tradeIndex + TRADES_PER_REQUEST);
  let trades = 0;
  for (const [offset, trade] of slice.entries()) {
    const traderId = userIds.get(trade.trader);
    if (!traderId) throw new Error(`Missing trader ${trade.trader}`);
    const result = await executeTrade(traderId, {
      marketId,
      outcomeId: outcomeId(trade.outcome),
      kind: trade.kind,
      amount: trade.amount,
      idempotencyKey: randomUUID(),
      occurredAt: new Date(referenceTime - trade.hoursAgo * 3_600_000),
    });
    if (!result.accepted) {
      throw new Error(`Trade failed on ${market.question} #${tradeIndex + offset}: ${result.code} ${result.message}`);
    }
    trades += 1;
  }

  const nextTrade = tradeIndex + slice.length;
  if (nextTrade < market.trades.length) {
    return { createdMarket, trades, nextMarketIndex: index, nextTradeIndex: nextTrade };
  }
  const nextMarketIndex = index + 1 < MARKETS.length ? index + 1 : null;
  return {
    createdMarket,
    trades,
    nextMarketIndex,
    nextTradeIndex: nextMarketIndex == null ? null : 0,
  };
}
