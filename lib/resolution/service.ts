import "server-only";
import type { TransactionSql } from "postgres";
import { z } from "zod";
import { database, numeric } from "@/lib/db/client";
import { prices } from "@/lib/lmsr";
import { MONEY_SCALE } from "@/lib/trading/money";

/** An expected, user-facing failure (wrong market state, missing input). */
export class ResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResolutionError";
  }
}

const resolveSchema = z.object({
  marketId: z.string().uuid(),
  /** null voids the market and refunds net cost instead of paying a winner. */
  outcomeId: z.string().uuid().nullable(),
  rationale: z.string().trim().min(5).max(2_000),
  /** Admin cancel/refund may decide immediately even during a dispute window. */
  bypassDisputeWindow: z.boolean().default(false),
});

export type ResolveMarketInput = z.input<typeof resolveSchema>;

export type SettlementEntry = {
  userId: string;
  displayName: string;
  walletDelta: number;
  /** Shares removed from the user's positions, keyed by outcome ID. */
  positionDelta: Record<string, number>;
};

type Decision = {
  id: string;
  decision: "resolved" | "voided" | "corrected";
  finalOutcomeId: string | null;
  rationale: string;
  decidedBy: string;
  createdAt: Date;
};

// Payouts round down to six decimals, like sale proceeds, so rounding never creates play money.
const floorMoney = (value: number) => Math.floor((value + Number.EPSILON) * MONEY_SCALE) / MONEY_SCALE;

async function assertAdmin(tx: TransactionSql, adminId: string): Promise<void> {
  const [admin] = await tx<{ isAdmin: boolean }[]>`select is_admin as "isAdmin" from users where id = ${adminId}`;
  if (!admin?.isAdmin) throw new ResolutionError("Administrator access required.");
}

async function latestDecision(tx: TransactionSql, marketId: string): Promise<Decision | null> {
  const [decision] = await tx<Decision[]>`
    select id, decision, final_outcome_id as "finalOutcomeId", rationale, decided_by as "decidedBy",
      created_at as "createdAt"
    from resolution_decisions where market_id = ${marketId}
    order by created_at desc, id desc limit 1
  `;
  return decision ?? null;
}

async function marketIsPaidOut(tx: TransactionSql, marketId: string): Promise<boolean> {
  // A payout belongs to the decision it settled. Reopening a market leaves that
  // history in place, and the new decision can be paid once the market is resolved again.
  const [row] = await tx<{ paid: boolean }[]>`
    select exists (
      select 1 from markets m
      where m.id = ${marketId}
        and m.status in ('resolved', 'voided')
        and exists (
          select 1 from settlement_runs r
          where r.market_id = m.id
            and r.decision_id = (
              select d.id from resolution_decisions d
              where d.market_id = m.id
              order by d.created_at desc, d.id desc
              limit 1
            )
        )
    ) as paid
  `;
  return row.paid;
}

/**
 * Who receives what for a decision. A resolved market pays 1 per winning share.
 * A voided market refunds each user's net cost (buys minus sale proceeds); users
 * who already took out more than they paid in keep it and receive nothing.
 */
async function computeSettlement(
  tx: TransactionSql,
  marketId: string,
  finalOutcomeId: string | null,
): Promise<SettlementEntry[]> {
  const positions = await tx<{ userId: string; outcomeId: string; shares: string }[]>`
    select user_id as "userId", outcome_id as "outcomeId", share_quantity as shares
    from positions where market_id = ${marketId} and share_quantity > 0
  `;
  const netCosts = finalOutcomeId ? [] : await tx<{ userId: string; netCost: string }[]>`
    select user_id as "userId", (-sum(wallet_cash_delta))::text as "netCost"
    from trades where market_id = ${marketId} group by user_id
  `;
  const userIds = [...new Set([...positions.map((row) => row.userId), ...netCosts.map((row) => row.userId)])];
  if (!userIds.length) return [];
  const names = await tx<{ id: string; displayName: string }[]>`
    select id, display_name as "displayName" from users where id = any(${userIds})
  `;
  const nameById = new Map(names.map((row) => [row.id, row.displayName]));
  const netCostById = new Map(netCosts.map((row) => [row.userId, numeric(row.netCost)]));

  return userIds
    .map((userId) => {
      const held = positions.filter((row) => row.userId === userId);
      const positionDelta = Object.fromEntries(held.map((row) => [row.outcomeId, -numeric(row.shares)]));
      const walletDelta = finalOutcomeId
        ? floorMoney(held.filter((row) => row.outcomeId === finalOutcomeId).reduce((sum, row) => sum + numeric(row.shares), 0))
        : floorMoney(Math.max(0, netCostById.get(userId) ?? 0));
      return { userId, displayName: nameById.get(userId) ?? "Unknown", walletDelta, positionDelta };
    })
    .filter((entry) => entry.walletDelta > 0 || Object.keys(entry.positionDelta).length > 0)
    // A fixed order keeps wallet row locks consistent between concurrent payouts.
    .sort((left, right) => left.userId.localeCompare(right.userId));
}

/** Ends trading immediately. Lets an admin close a market before its scheduled close time. */
export async function closeTradingNow(adminId: string, marketId: string): Promise<void> {
  const sql = database();
  await sql.begin(async (tx) => {
    await assertAdmin(tx, adminId);
    const [market] = await tx<{ status: string; conditionVersion: number }[]>`
      select status, current_condition_version as "conditionVersion" from markets where id = ${marketId} for update
    `;
    if (!market) throw new ResolutionError("Market not found.");
    if (market.status !== "open") throw new ResolutionError("Only an open market can be closed.");
    await tx`
      update markets set status = 'closed', trading_closes_at = least(trading_closes_at, now()) where id = ${marketId}
    `;
    await tx`
      insert into research_events (event_type, actor_user_id, market_id, condition_version, payload)
      values ('market.closed', ${adminId}, ${marketId}, ${market.conditionVersion}, ${tx.json({ manual: true })})
    `;
  });
}

/** Moves the trading close / resolution-ready time for an open market. */
export async function updateTradingClosesAt(adminId: string, marketId: string, tradingClosesAt: Date): Promise<void> {
  if (!(tradingClosesAt instanceof Date) || Number.isNaN(tradingClosesAt.getTime())) {
    throw new ResolutionError("Enter a valid trading close time.");
  }
  const sql = database();
  await sql.begin(async (tx) => {
    await assertAdmin(tx, adminId);
    const [market] = await tx<{ status: string; tradingClosesAt: Date; conditionVersion: number; databaseNow: Date }[]>`
      select status, trading_closes_at as "tradingClosesAt", current_condition_version as "conditionVersion",
        now() as "databaseNow"
      from markets where id = ${marketId} for update
    `;
    if (!market) throw new ResolutionError("Market not found.");
    if (market.status !== "open") throw new ResolutionError("Only an open market's trading schedule can change.");
    if (tradingClosesAt <= market.databaseNow) {
      throw new ResolutionError("Trading close must be in the future. Use Close trading now to end it immediately.");
    }
    await tx`update markets set trading_closes_at = ${tradingClosesAt} where id = ${marketId}`;
    await tx`
      insert into research_events (event_type, actor_user_id, market_id, condition_version, payload)
      values (
        'market.trading_closes_updated', ${adminId}, ${marketId}, ${market.conditionVersion},
        ${tx.json({ previousClosesAt: market.tradingClosesAt, tradingClosesAt })}
      )
    `;
  });
}

/**
 * Cancels a market and refunds each trader's net cost. Money that traders already
 * took out as sale proceeds is not clawed back.
 */
export async function cancelAndRefundMarket(
  adminId: string,
  marketId: string,
  rationale: string,
): Promise<{ totalPaid: number; recipients: number }> {
  const reason = rationale.trim();
  if (reason.length < 5) throw new ResolutionError("Give a short reason (at least 5 characters) for cancelling.");
  const sql = database();
  const [market] = await sql<{ status: string }[]>`select status from markets where id = ${marketId}`;
  if (!market) throw new ResolutionError("Market not found.");
  if (market.status === "draft") throw new ResolutionError("A draft market cannot be cancelled this way.");

  const alreadyPaid = await sql.begin(async (tx) => marketIsPaidOut(tx, marketId));
  if (alreadyPaid) throw new ResolutionError("This market has already been paid out.");

  if (market.status === "open") await closeTradingNow(adminId, marketId);
  if (market.status !== "voided") {
    await resolveMarket(adminId, {
      marketId,
      outcomeId: null,
      rationale: reason,
      bypassDisputeWindow: true,
    });
  }
  return executePayout(adminId, marketId);
}

/**
 * Records the outcome of a closed market. Payouts are a separate step
 * (executePayout), so a decision can still be corrected until then.
 */
export async function resolveMarket(adminId: string, raw: ResolveMarketInput): Promise<string> {
  const parsed = resolveSchema.safeParse(raw);
  if (!parsed.success) throw new ResolutionError("Choose an outcome and give a reason of at least 5 characters.");
  const input = parsed.data;
  const sql = database();
  return sql.begin(async (tx) => {
    await assertAdmin(tx, adminId);
    const [market] = await tx<{
      status: string; tradingClosesAt: Date; databaseNow: Date; liquidity: string; conditionVersion: number;
    }[]>`
      select status, trading_closes_at as "tradingClosesAt", now() as "databaseNow",
        liquidity_parameter as liquidity, current_condition_version as "conditionVersion"
      from markets where id = ${input.marketId} for update
    `;
    if (!market) throw new ResolutionError("Market not found.");
    if (market.status === "draft") throw new ResolutionError("A draft market cannot be resolved.");
    if (market.databaseNow < market.tradingClosesAt) {
      throw new ResolutionError("Trading is still open. Close trading before resolving.");
    }
    if (await marketIsPaidOut(tx, input.marketId)) {
      throw new ResolutionError("This market has already been paid out, so its resolution can no longer change.");
    }
    if (market.status === "pending_resolution" && !input.bypassDisputeWindow) {
      // An undisputed proposal is decided only after its dispute window, so traders get the full time to object.
      const [proposal] = await tx<{ windowOpen: boolean; closesAt: Date }[]>`
        select now() < dispute_closes_at as "windowOpen", dispute_closes_at as "closesAt"
        from resolution_proposals where market_id = ${input.marketId}
      `;
      if (proposal?.windowOpen) {
        const closes = new Intl.DateTimeFormat("en-US", {
          dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York",
        }).format(proposal.closesAt);
        throw new ResolutionError(`A proposed resolution is open for disputes until ${closes} ET.`);
      }
    }
    const outcomes = await tx<{ id: string; quantity: string }[]>`
      select id, quantity from market_outcomes where market_id = ${input.marketId} order by display_order
    `;
    if (input.outcomeId && !outcomes.some((outcome) => outcome.id === input.outcomeId)) {
      throw new ResolutionError("That outcome does not belong to this market.");
    }

    const previous = await latestDecision(tx, input.marketId);
    const kind = previous ? "corrected" : input.outcomeId ? "resolved" : "voided";
    const [decision] = await tx<{ id: string }[]>`
      insert into resolution_decisions (market_id, final_outcome_id, decision, decided_by, rationale)
      values (${input.marketId}, ${input.outcomeId}, ${kind}, ${adminId}, ${input.rationale})
      returning id
    `;
    await tx`
      update markets set status = ${input.outcomeId ? "resolved" : "voided"}, resolved_outcome_id = ${input.outcomeId}
      where id = ${input.marketId}
    `;

    const quantities = outcomes.map((outcome) => numeric(outcome.quantity));
    await tx`
      insert into market_price_snapshots (market_id, snapshot_kind, quantities, prices, condition_version)
      values (
        ${input.marketId}, 'resolution', ${tx.json(quantities)},
        ${tx.json(prices(quantities, numeric(market.liquidity)))}, ${market.conditionVersion}
      )
      on conflict (market_id, snapshot_kind, intended_at) do nothing
    `;
    const eventType = previous ? "market.resolution_corrected" : input.outcomeId ? "market.resolved" : "market.voided";
    await tx`
      insert into research_events (event_type, actor_user_id, market_id, condition_version, payload)
      values (
        ${eventType}, ${adminId}, ${input.marketId}, ${market.conditionVersion},
        ${tx.json({
          decisionId: decision.id, finalOutcomeId: input.outcomeId, rationale: input.rationale,
          previousDecisionId: previous?.id ?? null,
        })}
      )
    `;
    return decision.id;
  });
}

/** Pays out the market's latest decision. Runs at most once for that decision. */
export async function executePayout(
  adminId: string,
  marketId: string,
): Promise<{ runId: string; totalPaid: number; recipients: number }> {
  const sql = database();
  return sql.begin(async (tx) => {
    await assertAdmin(tx, adminId);
    const [market] = await tx<{ status: string; conditionVersion: number }[]>`
      select status, current_condition_version as "conditionVersion" from markets where id = ${marketId} for update
    `;
    if (!market) throw new ResolutionError("Market not found.");
    if (market.status !== "resolved" && market.status !== "voided") {
      throw new ResolutionError("Resolve the market before paying out.");
    }
    if (await marketIsPaidOut(tx, marketId)) throw new ResolutionError("This market has already been paid out.");
    const decision = await latestDecision(tx, marketId);
    if (!decision) throw new ResolutionError("Resolve the market before paying out.");

    const entries = await computeSettlement(tx, marketId, decision.finalOutcomeId);
    const runKind = decision.finalOutcomeId ? "payout" : "void_refund";
    const [run] = await tx<{ id: string }[]>`
      insert into settlement_runs (market_id, decision_id, run_kind)
      values (${marketId}, ${decision.id}, ${runKind}) returning id
    `;
    for (const entry of entries) {
      await tx`
        update wallets set available_balance = available_balance + ${entry.walletDelta} where user_id = ${entry.userId}
      `;
      await tx`
        insert into settlement_entries (settlement_run_id, user_id, wallet_delta, position_delta)
        values (${run.id}, ${entry.userId}, ${entry.walletDelta}, ${tx.json(entry.positionDelta)})
      `;
    }
    await tx`update positions set share_quantity = 0 where market_id = ${marketId} and share_quantity > 0`;

    const totalPaid = entries.reduce((sum, entry) => sum + entry.walletDelta, 0);
    const recipients = entries.filter((entry) => entry.walletDelta > 0).length;
    await tx`
      insert into research_events (event_type, actor_user_id, market_id, condition_version, payload)
      values (
        'settlement.completed', ${adminId}, ${marketId}, ${market.conditionVersion},
        ${tx.json({ runId: run.id, runKind, decisionId: decision.id, totalPaid, recipients, entries: entries.length })}
      )
    `;
    return { runId: run.id, totalPaid, recipients };
  });
}

export type ResolutionState = {
  status: string;
  tradingClosesAt: Date;
  tradingClosed: boolean;
  outcomes: { id: string; label: string }[];
  decisions: (Decision & { outcomeLabel: string | null; decidedByName: string })[];
  payout: { runId: string; runKind: string; paidAt: Date } | null;
  /** Actual entries once paid out; otherwise a preview of the latest decision. */
  entries: SettlementEntry[];
};

export async function getResolutionState(marketId: string): Promise<ResolutionState | null> {
  const sql = database();
  return sql.begin(async (tx) => {
    const [market] = await tx<{ status: string; tradingClosesAt: Date; databaseNow: Date }[]>`
      select status, trading_closes_at as "tradingClosesAt", now() as "databaseNow" from markets where id = ${marketId}
    `;
    if (!market) return null;
    const outcomes = await tx<{ id: string; label: string }[]>`
      select id, label from market_outcomes where market_id = ${marketId} order by display_order
    `;
    const decisions = await tx<(Decision & { outcomeLabel: string | null; decidedByName: string })[]>`
      select d.id, d.decision, d.final_outcome_id as "finalOutcomeId", d.rationale, d.decided_by as "decidedBy",
        d.created_at as "createdAt", o.label as "outcomeLabel", u.display_name as "decidedByName"
      from resolution_decisions d
      join users u on u.id = d.decided_by
      left join market_outcomes o on o.id = d.final_outcome_id
      where d.market_id = ${marketId}
      order by d.created_at desc, d.id desc
    `;
    const latestDecisionId = decisions[0]?.id;
    const [run] = await tx<{ runId: string; runKind: string; paidAt: Date }[]>`
      select id as "runId", run_kind as "runKind", created_at as "paidAt"
      from settlement_runs
      where market_id = ${marketId} and decision_id = ${latestDecisionId ?? null}
      order by created_at desc limit 1
    `;
    const currentRun = market.status === "resolved" || market.status === "voided" ? run ?? null : null;
    let entries: SettlementEntry[] = [];
    if (currentRun) {
      const rows = await tx<{ userId: string; displayName: string; walletDelta: string; positionDelta: Record<string, number> }[]>`
        select e.user_id as "userId", u.display_name as "displayName", e.wallet_delta as "walletDelta",
          e.position_delta as "positionDelta"
        from settlement_entries e join users u on u.id = e.user_id
        where e.settlement_run_id = ${currentRun.runId}
        order by e.wallet_delta desc, u.display_name
      `;
      entries = rows.map((row) => ({ ...row, walletDelta: numeric(row.walletDelta) }));
    } else if (decisions[0] && (market.status === "resolved" || market.status === "voided")) {
      entries = (await computeSettlement(tx, marketId, decisions[0].finalOutcomeId))
        .sort((left, right) => right.walletDelta - left.walletDelta || left.displayName.localeCompare(right.displayName));
    }
    return {
      status: market.status,
      tradingClosesAt: market.tradingClosesAt,
      tradingClosed: market.status !== "open" || market.databaseNow >= market.tradingClosesAt,
      outcomes,
      decisions,
      payout: currentRun,
      entries,
    };
  });
}
