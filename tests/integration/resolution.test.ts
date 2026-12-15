import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeTradingNow, executePayout, getResolutionState, resolveMarket,
} from "@/lib/resolution/service";
import { executeTrade, type TradeInput } from "@/lib/trading/service";
import { createTestMarket, createUser, resetDatabase, sql, testDatabaseUrl, type TestUser } from "./helpers";

const integration = describe.skipIf(!testDatabaseUrl);

async function trade(user: TestUser, marketId: string, outcomeId: string, kind: TradeInput["kind"], amount: number) {
  const result = await executeTrade(user.id, { marketId, outcomeId, kind, amount, idempotencyKey: randomUUID() });
  expect(result.accepted).toBe(true);
  return result;
}

async function balance(user: TestUser): Promise<number> {
  const [row] = await sql!<{ balance: string }[]>`select available_balance as balance from wallets where user_id = ${user.id}`;
  return Number(row.balance);
}

async function shares(user: TestUser, outcomeId: string): Promise<number> {
  const [row] = await sql!<{ shares: string }[]>`
    select share_quantity as shares from positions where user_id = ${user.id} and outcome_id = ${outcomeId}
  `;
  return Number(row?.shares ?? 0);
}

integration("market resolution and payout", () => {
  let admin: TestUser;
  let alice: TestUser;
  let bob: TestUser;
  let carol: TestUser;

  beforeAll(async () => {
    await resetDatabase();
    admin = await createUser("Admin", true);
    alice = await createUser("Alice");
    bob = await createUser("Bob");
    carol = await createUser("Carol");
  }, 30_000);

  afterAll(async () => { await sql?.end(); });

  it("resolves only after trading closes, then pays 1 per winning share exactly once", async () => {
    const market = await createTestMarket(admin.id);
    const [yes, no] = market.outcomeIds;
    await trade(alice, market.id, yes, "buy_budget", 60);
    await trade(bob, market.id, no, "buy_budget", 80);
    await trade(carol, market.id, yes, "buy_shares", 12.5);

    await expect(resolveMarket(admin.id, { marketId: market.id, outcomeId: yes, rationale: "Too early" }))
      .rejects.toThrow("Trading is still open");
    await closeTradingNow(admin.id, market.id);
    const lateTrade = await executeTrade(bob.id, { marketId: market.id, outcomeId: no, kind: "buy_shares", amount: 1, idempotencyKey: randomUUID() });
    expect(lateTrade).toMatchObject({ accepted: false, code: "MARKET_CLOSED" });

    await expect(executePayout(admin.id, market.id)).rejects.toThrow("Resolve the market before paying out");
    await resolveMarket(admin.id, { marketId: market.id, outcomeId: yes, rationale: "It rained on Saturday." });

    const aliceShares = await shares(alice, yes);
    const carolShares = await shares(carol, yes);
    const before = { alice: await balance(alice), bob: await balance(bob), carol: await balance(carol) };

    // The admin preview matches what is then paid.
    const preview = await getResolutionState(market.id);
    expect(preview?.status).toBe("resolved");
    expect(preview?.payout).toBeNull();
    const previewByUser = new Map(preview!.entries.map((entry) => [entry.userId, entry.walletDelta]));
    expect(previewByUser.get(alice.id)).toBeCloseTo(aliceShares, 5);
    expect(previewByUser.get(carol.id)).toBeCloseTo(12.5, 5);
    expect(previewByUser.get(bob.id)).toBe(0);

    const result = await executePayout(admin.id, market.id);
    expect(result.recipients).toBe(2);
    expect(result.totalPaid).toBeCloseTo(aliceShares + carolShares, 5);

    expect(await balance(alice)).toBeCloseTo(before.alice + aliceShares, 5);
    expect(await balance(carol)).toBeCloseTo(before.carol + 12.5, 5);
    expect(await balance(bob)).toBeCloseTo(before.bob, 6);
    // Payouts round down, never up.
    expect(await balance(alice)).toBeLessThanOrEqual(before.alice + aliceShares + 1e-9);

    const [{ remaining }] = await sql!<{ remaining: string }[]>`
      select coalesce(sum(share_quantity), 0)::text as remaining from positions where market_id = ${market.id}
    `;
    expect(Number(remaining)).toBe(0);

    await expect(executePayout(admin.id, market.id)).rejects.toThrow("already been paid out");
    await expect(resolveMarket(admin.id, { marketId: market.id, outcomeId: no, rationale: "Changed my mind" }))
      .rejects.toThrow("already been paid out");

    const [{ runs }] = await sql!<{ runs: number }[]>`select count(*)::int as runs from settlement_runs where market_id = ${market.id}`;
    expect(runs).toBe(1);
    const events = await sql!<{ eventType: string }[]>`
      select event_type as "eventType" from research_events
      where market_id = ${market.id} and event_type in ('market.closed', 'market.resolved', 'settlement.completed')
      order by sequence_id
    `;
    expect(events.map((event) => event.eventType)).toEqual(["market.closed", "market.resolved", "settlement.completed"]);
    const after = await getResolutionState(market.id);
    expect(after?.payout?.runKind).toBe("payout");
    expect(after?.entries).toHaveLength(3);
  });

  it("pays out only once when two admins press the button at the same time", async () => {
    const market = await createTestMarket(admin.id);
    const [yes] = market.outcomeIds;
    await trade(alice, market.id, yes, "buy_shares", 10);
    await closeTradingNow(admin.id, market.id);
    await resolveMarket(admin.id, { marketId: market.id, outcomeId: yes, rationale: "Resolved for concurrency test." });
    const start = await balance(alice);

    const results = await Promise.allSettled([executePayout(admin.id, market.id), executePayout(admin.id, market.id)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await balance(alice)).toBeCloseTo(start + 10, 6);
  });

  it("lets an admin correct the resolution before payout and pays the corrected outcome", async () => {
    const market = await createTestMarket(admin.id);
    const [yes, no] = market.outcomeIds;
    await trade(alice, market.id, yes, "buy_shares", 20);
    await trade(bob, market.id, no, "buy_shares", 30);
    await closeTradingNow(admin.id, market.id);
    await resolveMarket(admin.id, { marketId: market.id, outcomeId: yes, rationale: "Initial call." });
    await resolveMarket(admin.id, { marketId: market.id, outcomeId: no, rationale: "Correction: the official report said no rain." });

    const decisions = await sql!<{ decision: string }[]>`
      select decision from resolution_decisions where market_id = ${market.id} order by created_at
    `;
    expect(decisions.map((row) => row.decision)).toEqual(["resolved", "corrected"]);

    const [aliceStart, bobStart] = [await balance(alice), await balance(bob)];
    await executePayout(admin.id, market.id);
    expect(await balance(alice)).toBeCloseTo(aliceStart, 6);
    expect(await balance(bob)).toBeCloseTo(bobStart + 30, 6);
    const [state] = await sql!<{ status: string; resolvedOutcomeId: string }[]>`
      select status, resolved_outcome_id as "resolvedOutcomeId" from markets where id = ${market.id}
    `;
    expect(state).toEqual({ status: "resolved", resolvedOutcomeId: no });
  });

  it("voids a market by refunding each trader's net cost, without clawing back trading profits", async () => {
    const market = await createTestMarket(admin.id);
    const [yes, no] = market.outcomeIds;
    const start = { alice: await balance(alice), bob: await balance(bob), carol: await balance(carol) };

    // Alice buys early and sells after Bob pushes the price up, so she takes out more than she put in.
    await trade(alice, market.id, yes, "buy_shares", 40);
    await trade(bob, market.id, yes, "buy_budget", 150);
    await trade(alice, market.id, yes, "sell_shares", 40);
    // Carol buys and partly sells back at a loss.
    await trade(carol, market.id, no, "buy_shares", 30);
    await trade(carol, market.id, no, "sell_shares", 10);

    const aliceAfterTrading = await balance(alice);
    expect(aliceAfterTrading).toBeGreaterThan(start.alice);

    await closeTradingNow(admin.id, market.id);
    await resolveMarket(admin.id, { marketId: market.id, outcomeId: null, rationale: "Event was cancelled." });
    const result = await executePayout(admin.id, market.id);

    expect(await balance(bob)).toBeCloseTo(start.bob, 5);
    expect(await balance(carol)).toBeCloseTo(start.carol, 5);
    expect(await balance(alice)).toBeCloseTo(aliceAfterTrading, 6);
    expect(result.recipients).toBe(2);
    const [{ status }] = await sql!<{ status: string }[]>`select status from markets where id = ${market.id}`;
    expect(status).toBe("voided");
    const [{ runKind }] = await sql!<{ runKind: string }[]>`
      select run_kind as "runKind" from settlement_runs where market_id = ${market.id}
    `;
    expect(runKind).toBe("void_refund");
  });

  it("rejects resolution by non-admins and outcomes from another market", async () => {
    const market = await createTestMarket(admin.id);
    const other = await createTestMarket(admin.id);
    await expect(closeTradingNow(alice.id, market.id)).rejects.toThrow("Administrator access required");
    await closeTradingNow(admin.id, market.id);
    await expect(resolveMarket(alice.id, { marketId: market.id, outcomeId: market.outcomeIds[0], rationale: "I win." }))
      .rejects.toThrow("Administrator access required");
    await expect(resolveMarket(admin.id, { marketId: market.id, outcomeId: other.outcomeIds[0], rationale: "Wrong market." }))
      .rejects.toThrow("does not belong to this market");
    await expect(resolveMarket(admin.id, { marketId: market.id, outcomeId: market.outcomeIds[0], rationale: "" }))
      .rejects.toThrow("reason of at least 5 characters");
    await resolveMarket(admin.id, { marketId: market.id, outcomeId: market.outcomeIds[0], rationale: "Valid resolution." });
    await expect(executePayout(alice.id, market.id)).rejects.toThrow("Administrator access required");
  });
});
