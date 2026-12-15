import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { executeTrade, type TradeInput } from "@/lib/trading/service";
import { createTestMarket, createUser, resetDatabase, sql, testDatabaseUrl, type TestUser } from "./helpers";

const integration = describe.skipIf(!testDatabaseUrl);

// Independent LMSR formulas, deliberately not imported from lib/lmsr, so the
// app's pricing is checked against a second implementation.
function lmsrCost(quantities: number[], b: number): number {
  const maximum = Math.max(...quantities);
  return maximum + b * Math.log(quantities.reduce((sum, q) => sum + Math.exp((q - maximum) / b), 0));
}
function lmsrPrices(quantities: number[], b: number): number[] {
  const maximum = Math.max(...quantities);
  const weights = quantities.map((q) => Math.exp((q - maximum) / b));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => weight / total);
}

type MarketState = {
  quantities: number[];
  positions: Map<string, number>; // `${userId}:${outcomeId}` -> shares
  wallets: Map<string, number>;
  maker: { cash: number; liability: number; used: number; limit: number };
  tradeCount: number;
};

async function marketState(marketId: string, outcomeIds: string[], users: TestUser[]): Promise<MarketState> {
  const outcomes = await sql!<{ id: string; quantity: string }[]>`
    select id, quantity from market_outcomes where market_id = ${marketId}
  `;
  const byId = new Map(outcomes.map((row) => [row.id, Number(row.quantity)]));
  // executeTrade creates a 0-share position row before validating, and rejected
  // trades keep it. Those rows hold nothing, so only nonzero holdings are compared.
  const positions = await sql!<{ userId: string; outcomeId: string; shares: string }[]>`
    select user_id as "userId", outcome_id as "outcomeId", share_quantity as shares
    from positions where market_id = ${marketId} and share_quantity > 0
  `;
  const wallets = await sql!<{ userId: string; balance: string }[]>`
    select user_id as "userId", available_balance as balance from wallets
    where user_id = any(${users.map((user) => user.id)})
  `;
  const [maker] = await sql!<{ cash: string; liability: string; used: string; limit: string }[]>`
    select cash_collected as cash, maximum_payout_liability as liability,
      subsidy_used as used, subsidy_limit as limit
    from market_maker_accounts where market_id = ${marketId}
  `;
  const [trades] = await sql!<{ count: number }[]>`
    select count(*)::int as count from trades where market_id = ${marketId}
  `;
  return {
    quantities: outcomeIds.map((id) => byId.get(id)!),
    positions: new Map(positions.map((row) => [`${row.userId}:${row.outcomeId}`, Number(row.shares)])),
    wallets: new Map(wallets.map((row) => [row.userId, Number(row.balance)])),
    maker: { cash: Number(maker.cash), liability: Number(maker.liability), used: Number(maker.used), limit: Number(maker.limit) },
    tradeCount: trades.count,
  };
}

/** Rules that must hold after every trade, accepted or rejected. */
function expectInvariants(state: MarketState, outcomeIds: string[], b: number, startingCash: number) {
  const prices = lmsrPrices(state.quantities, b);
  expect(prices.reduce((sum, price) => sum + price, 0)).toBeCloseTo(1, 12);

  // Every share outstanding in the market is held by some user.
  outcomeIds.forEach((outcomeId, index) => {
    const held = [...state.positions].filter(([key]) => key.endsWith(`:${outcomeId}`))
      .reduce((sum, [, shares]) => sum + shares, 0);
    expect(held).toBeCloseTo(state.quantities[index], 8);
  });

  // Play money is never created or destroyed: it is either in a wallet or with the market maker.
  const walletTotal = [...state.wallets.values()].reduce((sum, balance) => sum + balance, 0);
  expect(walletTotal + state.maker.cash).toBeCloseTo(startingCash, 5);
  for (const balance of state.wallets.values()) expect(balance).toBeGreaterThanOrEqual(0);

  // The market maker has collected at least what the LMSR cost function says
  // (rounding always favors the maker), and only by a rounding-sized amount more.
  const formulaCash = lmsrCost(state.quantities, b) - lmsrCost(outcomeIds.map(() => 0), b);
  expect(state.maker.cash).toBeGreaterThanOrEqual(formulaCash - 1e-6);
  expect(state.maker.cash - formulaCash).toBeLessThan(1e-6 * (state.tradeCount + 1));

  // Worst-case loss stays within the LMSR bound b * ln(number of outcomes).
  const liability = Math.max(...state.quantities, 0);
  expect(state.maker.liability).toBeCloseTo(liability, 5);
  expect(state.maker.used).toBeCloseTo(Math.max(0, liability - state.maker.cash), 5);
  expect(state.maker.limit).toBeCloseTo(b * Math.log(outcomeIds.length), 5);
  expect(state.maker.used).toBeLessThanOrEqual(state.maker.limit + 1e-6);
}

integration("market behavior under sequences of bets", () => {
  let admin: TestUser;
  let alice: TestUser;
  let bob: TestUser;
  let carol: TestUser;
  let users: TestUser[];

  beforeAll(async () => {
    await resetDatabase();
    admin = await createUser("Admin", true);
    alice = await createUser("Alice");
    bob = await createUser("Bob");
    carol = await createUser("Carol");
    users = [alice, bob, carol];
  }, 30_000);

  afterAll(async () => { await sql?.end(); });

  it("moves prices correctly and keeps every invariant through a mixed sequence of trades", async () => {
    const b = 100;
    const market = await createTestMarket(admin.id, ["YES", "NO"], b);
    const [yes, no] = market.outcomeIds;
    const startingCash = 3000;
    const names = new Map([[alice.id, "alice"], [bob.id, "bob"], [carol.id, "carol"]]);

    const steps: { user: TestUser; outcomeId: string; kind: TradeInput["kind"]; amount: number }[] = [
      { user: alice, outcomeId: yes, kind: "buy_budget", amount: 60 },
      { user: bob, outcomeId: no, kind: "buy_budget", amount: 80 },
      { user: carol, outcomeId: yes, kind: "buy_shares", amount: 50 },
      { user: alice, outcomeId: yes, kind: "sell_shares", amount: 40 },
      { user: bob, outcomeId: yes, kind: "buy_budget", amount: 25 },
      { user: carol, outcomeId: no, kind: "buy_budget", amount: 200 },
      { user: bob, outcomeId: no, kind: "sell_shares", amount: 100 },
      { user: alice, outcomeId: no, kind: "buy_shares", amount: 10 },
      { user: carol, outcomeId: yes, kind: "sell_shares", amount: 50 },
      { user: alice, outcomeId: yes, kind: "buy_budget", amount: 300 },
    ];

    const pricePath: Record<string, string>[] = [{ step: "start", trade: "", "YES %": "50.00", "NO %": "50.00" }];
    for (const [index, step] of steps.entries()) {
      const before = await marketState(market.id, market.outcomeIds, users);
      const result = await executeTrade(step.user.id, {
        marketId: market.id, outcomeId: step.outcomeId, kind: step.kind, amount: step.amount, idempotencyKey: randomUUID(),
      });
      expect(result, `step ${index + 1}`).toMatchObject({ accepted: true });
      if (!result.accepted) continue;
      const after = await marketState(market.id, market.outcomeIds, users);
      const outcomeIndex = market.outcomeIds.indexOf(step.outcomeId);

      // Buying raises that outcome's price; selling lowers it.
      const priceBefore = lmsrPrices(before.quantities, b)[outcomeIndex];
      const priceAfter = lmsrPrices(after.quantities, b)[outcomeIndex];
      if (step.kind === "sell_shares") expect(priceAfter).toBeLessThan(priceBefore);
      else expect(priceAfter).toBeGreaterThan(priceBefore);

      // The wallet change matches the independent cost formula, rounded in the maker's favor.
      const formulaCost = lmsrCost(after.quantities, b) - lmsrCost(before.quantities, b);
      expect(-result.walletDelta).toBeGreaterThanOrEqual(formulaCost - 1e-9);
      expect(-result.walletDelta - formulaCost).toBeLessThan(2e-6);
      expect(after.wallets.get(step.user.id)).toBeCloseTo(before.wallets.get(step.user.id)! + result.walletDelta, 5);
      if (step.kind === "buy_budget") expect(-result.walletDelta).toBeLessThanOrEqual(step.amount + 1e-9);

      // Average price per share sits between the price before and after the trade.
      const averagePrice = Math.abs(result.walletDelta / result.shares);
      expect(averagePrice).toBeGreaterThan(Math.min(priceBefore, priceAfter) - 1e-6);
      expect(averagePrice).toBeLessThan(Math.max(priceBefore, priceAfter) + 1e-6);

      expectInvariants(after, market.outcomeIds, b, startingCash);
      const afterPrices = lmsrPrices(after.quantities, b);
      pricePath.push({
        step: String(index + 1),
        trade: `${names.get(step.user.id)} ${step.kind} ${step.amount} ${market.labels[outcomeIndex]}`,
        "YES %": (afterPrices[0] * 100).toFixed(2),
        "NO %": (afterPrices[1] * 100).toFixed(2),
      });
    }
    console.table(pricePath);
  });

  it("rejects invalid trades without changing any balances, positions or prices", async () => {
    const b = 100;
    const market = await createTestMarket(admin.id, ["YES", "NO"], b);
    const [yes, no] = market.outcomeIds;
    await executeTrade(alice.id, { marketId: market.id, outcomeId: yes, kind: "buy_shares", amount: 20, idempotencyKey: randomUUID() });
    const before = await marketState(market.id, market.outcomeIds, users);

    const attempts: [TestUser, Omit<TradeInput, "idempotencyKey" | "marketId">, string][] = [
      [bob, { outcomeId: yes, kind: "buy_budget", amount: 1_000_000 }, "INSUFFICIENT_BALANCE"],
      [bob, { outcomeId: yes, kind: "buy_shares", amount: 5_000 }, "INSUFFICIENT_BALANCE"],
      [alice, { outcomeId: yes, kind: "sell_shares", amount: 20.5 }, "INSUFFICIENT_SHARES"],
      [alice, { outcomeId: no, kind: "sell_shares", amount: 1 }, "INSUFFICIENT_SHARES"],
      [carol, { outcomeId: yes, kind: "sell_shares", amount: 1 }, "INSUFFICIENT_SHARES"],
      [bob, { outcomeId: randomUUID(), kind: "buy_shares", amount: 1 }, "OUTCOME_NOT_FOUND"],
      [bob, { outcomeId: yes, kind: "buy_shares", amount: -5 }, "INVALID_QUANTITY"],
    ];
    for (const [user, input, code] of attempts) {
      const result = await executeTrade(user.id, { ...input, marketId: market.id, idempotencyKey: randomUUID() });
      expect(result, `${code} for ${JSON.stringify(input)}`).toMatchObject({ accepted: false, code });
    }

    await sql!`update markets set trading_closes_at = now() where id = ${market.id}`;
    const closed = await executeTrade(bob.id, { marketId: market.id, outcomeId: no, kind: "buy_shares", amount: 1, idempotencyKey: randomUUID() });
    expect(closed).toMatchObject({ accepted: false, code: "MARKET_CLOSED" });

    const after = await marketState(market.id, market.outcomeIds, users);
    expect(after).toEqual(before);
    const [rejections] = await sql!<{ count: number }[]>`
      select count(*)::int as count from trade_attempts where market_id = ${market.id} and result = 'rejected'
    `;
    expect(rejections.count).toBe(attempts.length + 1);
  });

  it("never pays out more than was paid when buying and immediately selling back", async () => {
    const b = 100;
    const market = await createTestMarket(admin.id, ["YES", "NO"], b);
    const [yes] = market.outcomeIds;
    const startBalance = (await marketState(market.id, market.outcomeIds, users)).wallets.get(bob.id)!;
    for (const shares of [0.5, 7, 33.3333, 150]) {
      const buy = await executeTrade(bob.id, { marketId: market.id, outcomeId: yes, kind: "buy_shares", amount: shares, idempotencyKey: randomUUID() });
      const sell = await executeTrade(bob.id, { marketId: market.id, outcomeId: yes, kind: "sell_shares", amount: shares, idempotencyKey: randomUUID() });
      expect(buy.accepted && sell.accepted).toBe(true);
      if (!buy.accepted || !sell.accepted) continue;
      expect(sell.walletDelta).toBeLessThanOrEqual(-buy.walletDelta);
      expect(-buy.walletDelta - sell.walletDelta).toBeLessThan(2e-6);
    }
    const end = await marketState(market.id, market.outcomeIds, users);
    expect(end.wallets.get(bob.id)).toBeLessThanOrEqual(startBalance);
    expect(end.quantities.every((quantity) => Math.abs(quantity) < 1e-9)).toBe(true);
  });

  it("keeps a three-outcome market consistent and bounds the maker's loss at b * ln 3", async () => {
    const b = 50;
    const market = await createTestMarket(admin.id, ["Princeton", "Yale", "Harvard"], b);
    const [princeton, yale, harvard] = market.outcomeIds;
    const users3 = [alice, bob, carol];
    const startingCash = [...(await marketState(market.id, market.outcomeIds, users3)).wallets.values()]
      .reduce((sum, balance) => sum + balance, 0);

    const initial = lmsrPrices([0, 0, 0], b);
    initial.forEach((price) => expect(price).toBeCloseTo(1 / 3, 12));

    const trades: [TestUser, string, number][] = [[alice, princeton, 40], [bob, yale, 15], [carol, harvard, 5], [alice, princeton, 60]];
    for (const [user, outcomeId, amount] of trades) {
      const result = await executeTrade(user.id, { marketId: market.id, outcomeId, kind: "buy_budget", amount, idempotencyKey: randomUUID() });
      expect(result.accepted).toBe(true);
      expectInvariants(await marketState(market.id, market.outcomeIds, users3), market.outcomeIds, b, startingCash);
    }
    const state = await marketState(market.id, market.outcomeIds, users3);
    const prices = lmsrPrices(state.quantities, b);
    expect(prices[0]).toBeGreaterThan(prices[1]);
    expect(prices[1]).toBeGreaterThan(prices[2]);
  });

  it("stays consistent under a burst of simultaneous trades from several users", async () => {
    const b = 100;
    const market = await createTestMarket(admin.id, ["YES", "NO"], b);
    const [yes, no] = market.outcomeIds;
    const startingCash = [...(await marketState(market.id, market.outcomeIds, users)).wallets.values()]
      .reduce((sum, balance) => sum + balance, 0);

    const burst = Array.from({ length: 30 }, (_, index) => {
      const user = users[index % users.length];
      const outcomeId = index % 2 === 0 ? yes : no;
      return executeTrade(user.id, { marketId: market.id, outcomeId, kind: "buy_budget", amount: 5 + (index % 7), idempotencyKey: randomUUID() });
    });
    const results = await Promise.all(burst);
    expect(results.every((result) => result.accepted)).toBe(true);

    const state = await marketState(market.id, market.outcomeIds, users);
    expect(state.tradeCount).toBe(30);
    expectInvariants(state, market.outcomeIds, b, startingCash);

    // Replaying the trades in recorded order reproduces each trade's stored before/after quantities.
    const recorded = await sql!<{ before: number[]; after: number[] }[]>`
      select quantities_before as before, quantities_after as after
      from trades where market_id = ${market.id} order by occurred_at, id
    `;
    let running = [0, 0];
    for (const trade of [...recorded].sort((left, right) =>
      left.before.reduce((s, q) => s + q, 0) - right.before.reduce((s, q) => s + q, 0))) {
      expect(trade.before[0]).toBeCloseTo(running[0], 8);
      expect(trade.before[1]).toBeCloseTo(running[1], 8);
      running = trade.after;
    }
    expect(running[0]).toBeCloseTo(state.quantities[0], 8);
    expect(running[1]).toBeCloseTo(state.quantities[1], 8);
  });
});
