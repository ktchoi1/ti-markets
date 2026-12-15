import { randomUUID } from "node:crypto";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMarket } from "@/lib/markets/service";
import { provisionDemoAdmin } from "@/lib/auth/demo";
import { updateResearchSettings } from "@/lib/research/admin";
import { executeTrade } from "@/lib/trading/service";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const integration = describe.skipIf(!testDatabaseUrl);
// Migration files contain an explicit BEGIN/COMMIT and therefore use one connection.
const sql = testDatabaseUrl ? postgres(testDatabaseUrl, { max: 1, prepare: false }) : null;

type TestUser = { id: string; email: string };

async function createUser(name: string, isAdmin = false): Promise<TestUser> {
  const email = `${name.toLocaleLowerCase().replaceAll(" ", "-")}-${randomUUID()}@example.test`;
  const [user] = await sql!<{ id: string }[]>`
    insert into users (display_name, is_admin) values (${name}, ${isAdmin}) returning id
  `;
  await sql!`insert into user_identities (user_id, email) values (${user.id}, ${email})`;
  await sql!`insert into wallets (user_id, available_balance) values (${user.id}, 1000)`;
  await sql!`
    insert into consent_records (user_id, document_version, action)
    values (${user.id}, '2026-10-draft', 'accepted')
  `;
  return { id: user.id, email };
}

async function createBinaryMarket(creatorId: string) {
  const id = await createMarket(creatorId, {
    question: `Will integration test ${randomUUID()} pass?`,
    resolutionCriteria: "Resolve YES when the test passes.",
    tradingClosesAt: new Date(Date.now() + 86_400_000),
    liquidityParameter: 100,
    outcomes: ["YES", "NO"],
  });
  const outcomes = await sql!<{ id: string; label: string }[]>`
    select id, label from market_outcomes where market_id = ${id} order by display_order
  `;
  return { id, yes: outcomes[0].id, no: outcomes[1].id };
}

integration("atomic PostgreSQL trading", () => {
  let admin: TestUser;
  let alice: TestUser;
  let bob: TestUser;

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    await sql!.unsafe("drop schema public cascade; create schema public;");
    await sql!.file(path.resolve("supabase/migrations/0001_phase_one_schema.sql"));
    admin = await createUser("Admin", true);
    alice = await createUser("Alice");
    bob = await createUser("Bob");
  }, 30_000);

  afterAll(async () => { await sql?.end(); });

  it("provisions an idempotent, consented instructor demo administrator", async () => {
    const email = `instructor-demo-${randomUUID()}@example.test`;
    const firstId = await provisionDemoAdmin(email);
    const secondId = await provisionDemoAdmin(email);
    expect(secondId).toBe(firstId);
    const [account] = await sql!<{ isAdmin: boolean; balance: string; consented: boolean }[]>`
      select u.is_admin as "isAdmin", w.available_balance as balance,
        exists (
          select 1 from consent_records cr
          join consent_documents cd on cd.version = cr.document_version
          where cr.user_id = u.id and cr.action = 'accepted' and cd.retired_at is null
        ) as consented
      from users u join wallets w on w.user_id = u.id where u.id = ${firstId}
    `;
    expect(account).toEqual({ isAdmin: true, balance: "1000.000000", consented: true });
  });

  it("serializes concurrent trades without corrupting quantities or balances", async () => {
    const market = await createBinaryMarket(admin.id);
    const [first, second] = await Promise.all([
      executeTrade(alice.id, { marketId: market.id, outcomeId: market.yes, kind: "buy_shares", amount: 25, idempotencyKey: randomUUID() }),
      executeTrade(bob.id, { marketId: market.id, outcomeId: market.yes, kind: "buy_shares", amount: 25, idempotencyKey: randomUUID() }),
    ]);
    expect(first.accepted).toBe(true);
    expect(second.accepted).toBe(true);
    const [outcome] = await sql!<{ quantity: string }[]>`select quantity from market_outcomes where id = ${market.yes}`;
    const [count] = await sql!<{ value: number }[]>`select count(*)::int as value from trades where market_id = ${market.id}`;
    expect(Number(outcome.quantity)).toBe(50);
    expect(count.value).toBe(2);
  });

  it("keeps backfilled demo creation metadata before its trade history", async () => {
    const createdAt = new Date(Date.now() - 2 * 86_400_000);
    const id = await createMarket(admin.id, {
      question: `Will backfill ${randomUUID()} remain chronological?`,
      resolutionCriteria: "Resolve YES when the backfill remains chronological.",
      tradingClosesAt: new Date(Date.now() + 86_400_000),
      createdAt,
      liquidityParameter: 100,
      outcomes: ["YES", "NO"],
    });
    const [outcome] = await sql!<{ id: string }[]>`
      select id from market_outcomes where market_id = ${id} order by display_order limit 1
    `;
    const occurredAt = new Date(createdAt.getTime() + 3_600_000);
    const result = await executeTrade(alice.id, {
      marketId: id,
      outcomeId: outcome.id,
      kind: "buy_shares",
      amount: 2,
      idempotencyKey: randomUUID(),
      occurredAt,
    });
    expect(result.accepted).toBe(true);

    const [timestamps] = await sql!<{
      marketCreatedAt: Date;
      snapshotCapturedAt: Date;
      eventOccurredAt: Date;
      tradeOccurredAt: Date;
    }[]>`
      select m.created_at as "marketCreatedAt",
        s.captured_at as "snapshotCapturedAt",
        e.occurred_at as "eventOccurredAt",
        t.occurred_at as "tradeOccurredAt"
      from markets m
      join market_price_snapshots s on s.market_id = m.id and s.snapshot_kind = 'creation'
      join research_events e on e.market_id = m.id and e.event_type = 'market.created'
      join trades t on t.market_id = m.id
      where m.id = ${id}
    `;
    expect(timestamps.marketCreatedAt.getTime()).toBe(createdAt.getTime());
    expect(timestamps.snapshotCapturedAt.getTime()).toBe(createdAt.getTime());
    expect(timestamps.eventOccurredAt.getTime()).toBe(createdAt.getTime());
    expect(timestamps.tradeOccurredAt.getTime()).toBe(occurredAt.getTime());
    expect(timestamps.tradeOccurredAt.getTime()).toBeGreaterThan(timestamps.marketCreatedAt.getTime());
  });

  it("deduplicates simultaneous retries", async () => {
    const market = await createBinaryMarket(admin.id);
    const key = randomUUID();
    const input = { marketId: market.id, outcomeId: market.yes, kind: "buy_shares" as const, amount: 5, idempotencyKey: key };
    const results = await Promise.all([executeTrade(alice.id, input), executeTrade(alice.id, input)]);
    expect(results.every((result) => result.accepted)).toBe(true);
    const [count] = await sql!<{ value: number }[]>`select count(*)::int as value from trades where idempotency_key = ${key}`;
    expect(count.value).toBe(1);
    const conflict = await executeTrade(alice.id, { ...input, amount: 6 });
    expect(conflict).toMatchObject({ accepted: false, code: "IDEMPOTENCY_CONFLICT" });
  });

  it("rejects insufficient balances and excessive sales without state changes", async () => {
    const market = await createBinaryMarket(admin.id);
    const tooLarge = await executeTrade(alice.id, { marketId: market.id, outcomeId: market.yes, kind: "buy_shares", amount: 1_000_000, idempotencyKey: randomUUID() });
    const shortSale = await executeTrade(alice.id, { marketId: market.id, outcomeId: market.yes, kind: "sell_shares", amount: 1, idempotencyKey: randomUUID() });
    expect(tooLarge).toMatchObject({ accepted: false, code: "INSUFFICIENT_BALANCE" });
    expect(shortSale).toMatchObject({ accepted: false, code: "INSUFFICIENT_SHARES" });
    const [outcome] = await sql!<{ quantity: string }[]>`select quantity from market_outcomes where id = ${market.yes}`;
    expect(Number(outcome.quantity)).toBe(0);
  });

  it("enforces subject permitted outcomes but allows selling owned YES shares", async () => {
    const market = await createBinaryMarket(admin.id);
    await updateResearchSettings(admin.id, {
      marketId: market.id,
      marketCategory: "outcome_controlled",
      experimentCondition: "yes-only",
      experimentVersion: "test-v1",
      tradingRule: "subject_allowed_outcomes",
      disclosurePolicy: "anonymous",
      assignmentMethod: "manual",
      allowedOutcomeIds: [market.yes],
      controllerUserIds: [alice.id],
      informationInsiderUserIds: [],
      emergencyChange: false,
    });
    const noPurchase = await executeTrade(alice.id, { marketId: market.id, outcomeId: market.no, kind: "buy_shares", amount: 5, idempotencyKey: randomUUID() });
    const yesPurchase = await executeTrade(alice.id, { marketId: market.id, outcomeId: market.yes, kind: "buy_shares", amount: 5, idempotencyKey: randomUUID() });
    const yesSale = await executeTrade(alice.id, { marketId: market.id, outcomeId: market.yes, kind: "sell_shares", amount: 2, idempotencyKey: randomUUID() });
    expect(noPurchase).toMatchObject({ accepted: false, code: "RULE_RESTRICTED_OUTCOME" });
    expect(yesPurchase.accepted).toBe(true);
    expect(yesSale.accepted).toBe(true);
  });

  it("enforces maximum payout exposure for subjects", async () => {
    const market = await createBinaryMarket(admin.id);
    await updateResearchSettings(admin.id, {
      marketId: market.id, marketCategory: "outcome_controlled", experimentCondition: "capped",
      experimentVersion: "test-v1", tradingRule: "position_cap", disclosurePolicy: "anonymous",
      assignmentMethod: "manual", allowedOutcomeIds: [], maxPayoutExposure: 10,
      controllerUserIds: [alice.id], informationInsiderUserIds: [], emergencyChange: false,
    });
    const rejected = await executeTrade(alice.id, { marketId: market.id, outcomeId: market.yes, kind: "buy_shares", amount: 10.01, idempotencyKey: randomUUID() });
    const accepted = await executeTrade(alice.id, { marketId: market.id, outcomeId: market.yes, kind: "buy_shares", amount: 10, idempotencyKey: randomUUID() });
    expect(rejected).toMatchObject({ accepted: false, code: "POSITION_CAP" });
    expect(accepted.accepted).toBe(true);
  });

  it("rejects trading at the database close-time boundary", async () => {
    const market = await createBinaryMarket(admin.id);
    await sql!`update markets set trading_closes_at = now() where id = ${market.id}`;
    const result = await executeTrade(alice.id, { marketId: market.id, outcomeId: market.yes, kind: "buy_shares", amount: 1, idempotencyKey: randomUUID() });
    expect(result).toMatchObject({ accepted: false, code: "MARKET_CLOSED" });
  });

  it("records invalid quantities and every expected rejection", async () => {
    const market = await createBinaryMarket(admin.id);
    const result = await executeTrade(alice.id, { marketId: market.id, outcomeId: market.yes, kind: "buy_shares", amount: 0, idempotencyKey: randomUUID() });
    expect(result).toMatchObject({ accepted: false, code: "INVALID_QUANTITY" });
    const [count] = await sql!<{ value: number }[]>`
      select count(*)::int as value from trade_attempts where market_id = ${market.id} and rejection_code = 'INVALID_QUANTITY'
    `;
    expect(count.value).toBe(1);
  });

  it("tracks market-maker cash, liability, and subsidy separately", async () => {
    const market = await createBinaryMarket(admin.id);
    await executeTrade(alice.id, { marketId: market.id, outcomeId: market.yes, kind: "buy_shares", amount: 30, idempotencyKey: randomUUID() });
    const [account] = await sql!<{ cash: string; liability: string; used: string; limit: string }[]>`
      select cash_collected as cash, maximum_payout_liability as liability,
        subsidy_used as used, subsidy_limit as limit from market_maker_accounts where market_id = ${market.id}
    `;
    expect(Number(account.cash)).toBeGreaterThan(0);
    expect(Number(account.liability)).toBe(30);
    expect(Number(account.used)).toBeLessThanOrEqual(Number(account.limit) + 0.000001);
  });

  it("does not classify creators and freezes conditions except audited emergencies", async () => {
    const market = await createBinaryMarket(alice.id);
    const trade = await executeTrade(alice.id, {
      marketId: market.id, outcomeId: market.yes, kind: "buy_shares", amount: 2, idempotencyKey: randomUUID(),
    });
    expect(trade.accepted).toBe(true);
    const [record] = await sql!<{ controller: boolean; insider: boolean }[]>`
      select trader_was_outcome_controller as controller, trader_was_information_insider as insider
      from trades where id = ${(trade as { tradeId: string }).tradeId}
    `;
    expect(record).toEqual({ controller: false, insider: false });
    const settings = {
      marketId: market.id, marketCategory: "public" as const, experimentCondition: "emergency-baseline",
      experimentVersion: "test-v2", tradingRule: "unrestricted" as const,
      disclosurePolicy: "anonymous" as const, assignmentMethod: "manual" as const,
      allowedOutcomeIds: [], controllerUserIds: [], informationInsiderUserIds: [],
    };
    await expect(updateResearchSettings(admin.id, { ...settings, emergencyChange: false })).rejects.toThrow("frozen");
    await expect(updateResearchSettings(admin.id, {
      ...settings, emergencyChange: true, changeReason: "Test-only audited correction",
    })).resolves.toBe(2);
    const [event] = await sql!<{ count: number }[]>`
      select count(*)::int as count from research_events
      where market_id = ${market.id} and event_type = 'experiment.condition_assigned'
        and payload->>'emergencyChange' = 'true'
    `;
    expect(event.count).toBe(1);
  });
});
