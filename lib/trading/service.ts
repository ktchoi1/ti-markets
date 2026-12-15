import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { database, numeric } from "@/lib/db/client";
import { quoteShareTrade, sharesForBudget } from "@/lib/lmsr";
import { settleLmsrCost } from "./money";

const tradeInputSchema = z.object({
  marketId: z.string().uuid(),
  outcomeId: z.string().uuid(),
  kind: z.enum(["buy_shares", "buy_budget", "sell_shares"]),
  amount: z.number().finite().positive().max(1_000_000),
  idempotencyKey: z.string().uuid(),
  /** Demo/seed only: pin trade history timestamps for charts. */
  occurredAt: z.coerce.date().optional(),
});

export type TradeInput = z.input<typeof tradeInputSchema>;
export type TradeResult =
  | { accepted: true; tradeId: string; shares: number; walletDelta: number; balanceAfter: number; pricesAfter: number[]; replayed?: boolean }
  | { accepted: false; code: string; message: string };

type LockedMarket = {
  id: string;
  status: string;
  tradingClosesAt: Date;
  databaseNow: Date;
  liquidityParameter: string;
  conditionVersion: number;
  marketCategory: string;
  experimentCondition: string;
  experimentVersion: string;
  tradingRule: string;
  disclosurePolicy: string;
  restrictionConfig: Record<string, unknown>;
};

const rejectionMessages: Record<string, string> = {
  MARKET_NOT_FOUND: "This market could not be found.",
  MARKET_CLOSED: "Trading has closed for this market.",
  OUTCOME_NOT_FOUND: "That outcome does not belong to this market.",
  CONSENT_REQUIRED: "Research consent is required before trading.",
  INSUFFICIENT_BALANCE: "You do not have enough play money for this trade.",
  INSUFFICIENT_SHARES: "You cannot sell more shares than you own.",
  RULE_RESTRICTED_OUTCOME: "This market's trading rule does not permit that purchase.",
  POSITION_CAP: "This trade would exceed the market's payout-exposure cap.",
  IDEMPOTENCY_CONFLICT: "This trade submission key was already used for a different request.",
  INVALID_QUANTITY: "Enter a valid trade amount.",
  NUMERIC_LIMIT: "This trade is outside the supported numeric range.",
};

const SHARE_SCALE = 10_000_000_000;
const floorShares = (value: number) => Math.floor((value + Number.EPSILON) * SHARE_SCALE) / SHARE_SCALE;

export async function executeTrade(userId: string, rawInput: TradeInput): Promise<TradeResult> {
  const parsed = tradeInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const uuid = z.string().uuid();
    const marketId = uuid.safeParse(rawInput.marketId).success ? rawInput.marketId : null;
    const outcomeId = uuid.safeParse(rawInput.outcomeId).success ? rawInput.outcomeId : null;
    const idempotencyKey = uuid.safeParse(rawInput.idempotencyKey).success ? rawInput.idempotencyKey : randomUUID();
    const kind = ["buy_shares", "buy_budget", "sell_shares"].includes(rawInput.kind)
      ? rawInput.kind : "buy_shares";
    const amount = Number.isFinite(rawInput.amount) ? rawInput.amount : 0;
    const sql = database();
    const [market] = marketId ? await sql<{ id: string; version: number }[]>`
      select id, current_condition_version as version from markets where id = ${marketId}
    ` : [];
    await sql.begin(async (tx) => {
      await tx`
        insert into trade_attempts (
          request_id, idempotency_key, user_id, market_id, outcome_id,
          requested_action, requested_amount, result, rejection_code
        ) values (
          ${randomUUID()}, ${idempotencyKey}, ${userId}, ${market?.id ?? null}, null,
          ${kind}, ${amount}, 'rejected', 'INVALID_QUANTITY'
        )
      `;
      await tx`
        insert into research_events (event_type, actor_user_id, market_id, condition_version, payload)
        values (
          'trade.rejected', ${userId}, ${market?.id ?? null}, ${market?.version ?? null},
          ${tx.json({ code: "INVALID_QUANTITY", outcomeId, validation: parsed.error.flatten() })}
        )
      `;
    });
    return { accepted: false, code: "INVALID_QUANTITY", message: rejectionMessages.INVALID_QUANTITY };
  }
  const input = parsed.data;
  const requestId = randomUUID();
  const sql = database();

  return sql.begin(async (tx) => {
    // Serializes retries with the same key before checking for an existing trade.
    await tx`select pg_advisory_xact_lock(hashtextextended(${`${userId}:${input.idempotencyKey}`}, 0))`;
    const [prior] = await tx<{
      id: string; marketId: string; outcomeId: string; requestedAction: string; requestedAmount: string;
      signedShares: string; walletCashDelta: string; balanceAfter: string; pricesAfter: number[];
    }[]>`
      select t.id, t.market_id as "marketId", t.outcome_id as "outcomeId",
        a.requested_action as "requestedAction", a.requested_amount as "requestedAmount",
        t.signed_shares as "signedShares", t.wallet_cash_delta as "walletCashDelta",
        t.balance_after as "balanceAfter", t.prices_after as "pricesAfter"
      from trades t join trade_attempts a on a.trade_id = t.id and a.result = 'accepted'
      where t.user_id = ${userId} and t.idempotency_key = ${input.idempotencyKey}
    `;
    if (prior) {
      const sameRequest = prior.marketId === input.marketId && prior.outcomeId === input.outcomeId
        && prior.requestedAction === input.kind && numeric(prior.requestedAmount) === input.amount;
      if (!sameRequest) {
        await tx`
          insert into trade_attempts (
            request_id, idempotency_key, user_id, requested_action, requested_amount,
            result, rejection_code, condition_snapshot
          ) values (
            ${requestId}, ${input.idempotencyKey}, ${userId}, ${input.kind}, ${input.amount},
            'rejected', 'IDEMPOTENCY_CONFLICT', ${tx.json({ originalTradeId: prior.id })}
          )
        `;
        await tx`
          insert into research_events (event_type, actor_user_id, trade_id, correlation_id, payload)
          values (
            'trade.rejected', ${userId}, ${prior.id}, ${requestId},
            ${tx.json({ code: "IDEMPOTENCY_CONFLICT", requestedMarketId: input.marketId, requestedOutcomeId: input.outcomeId })}
          )
        `;
        return { accepted: false, code: "IDEMPOTENCY_CONFLICT", message: rejectionMessages.IDEMPOTENCY_CONFLICT };
      }
      return {
        accepted: true as const, tradeId: prior.id, shares: numeric(prior.signedShares),
        walletDelta: numeric(prior.walletCashDelta), balanceAfter: numeric(prior.balanceAfter),
        pricesAfter: prior.pricesAfter, replayed: true,
      };
    }

    const [market] = await tx<LockedMarket[]>`
      select m.id, m.status, m.trading_closes_at as "tradingClosesAt", now() as "databaseNow",
        m.liquidity_parameter as "liquidityParameter", c.version as "conditionVersion",
        c.market_category as "marketCategory", c.experiment_condition as "experimentCondition",
        c.experiment_version as "experimentVersion", c.trading_rule as "tradingRule",
        c.disclosure_policy as "disclosurePolicy", c.restriction_config as "restrictionConfig"
      from markets m
      join market_condition_versions c on c.market_id = m.id and c.version = m.current_condition_version
      where m.id = ${input.marketId}
      for update of m
    `;

    const reject = async (code: keyof typeof rejectionMessages, marketExists = true): Promise<TradeResult> => {
      const conditionSnapshot = market ? {
        version: market.conditionVersion, tradingRule: market.tradingRule,
        disclosurePolicy: market.disclosurePolicy, experimentCondition: market.experimentCondition,
        experimentVersion: market.experimentVersion,
      } : null;
      await tx`
        insert into trade_attempts (
          request_id, idempotency_key, user_id, market_id, outcome_id,
          requested_action, requested_amount, result, rejection_code, condition_snapshot
        ) values (
          ${requestId}, ${input.idempotencyKey}, ${userId}, ${marketExists ? input.marketId : null}, null,
          ${input.kind}, ${input.amount}, 'rejected', ${code}, ${conditionSnapshot ? tx.json(conditionSnapshot) : null}
        )
      `;
      await tx`
        insert into research_events (
          event_type, actor_user_id, market_id, condition_version, correlation_id, payload
        ) values (
          'trade.rejected', ${userId}, ${marketExists ? input.marketId : null}, ${market?.conditionVersion ?? null},
          ${requestId}, ${tx.json({ code, kind: input.kind, amount: input.amount, outcomeId: input.outcomeId })}
        )
      `;
      return { accepted: false, code, message: rejectionMessages[code] };
    };

    if (!market) return reject("MARKET_NOT_FOUND", false);
    if (market.status !== "open" || market.databaseNow >= market.tradingClosesAt) return reject("MARKET_CLOSED");

    const [consent] = await tx<{ consented: boolean }[]>`
      select exists (
        select 1 from consent_records cr join consent_documents cd on cd.version = cr.document_version
        where cr.user_id = ${userId} and cr.action = 'accepted' and cd.retired_at is null
          and not exists (
            select 1 from consent_records later where later.user_id = cr.user_id
              and later.occurred_at > cr.occurred_at and later.action in ('declined', 'withdrawal_requested')
          )
      ) as consented
    `;
    if (!consent?.consented) return reject("CONSENT_REQUIRED");

    const outcomes = await tx<{ id: string; quantity: string }[]>`
      select id, quantity from market_outcomes where market_id = ${market.id} order by display_order for update
    `;
    const outcomeIndex = outcomes.findIndex((outcome) => outcome.id === input.outcomeId);
    if (outcomeIndex < 0) return reject("OUTCOME_NOT_FOUND");

    const [wallet] = await tx<{ availableBalance: string }[]>`
      select available_balance as "availableBalance" from wallets where user_id = ${userId} for update
    `;
    if (!wallet) throw new Error("Authenticated user has no wallet.");
    await tx`
      insert into positions (user_id, market_id, outcome_id, share_quantity)
      values (${userId}, ${market.id}, ${input.outcomeId}, 0)
      on conflict (user_id, outcome_id) do nothing
    `;
    const [position] = await tx<{ shareQuantity: string }[]>`
      select share_quantity as "shareQuantity" from positions
      where user_id = ${userId} and outcome_id = ${input.outcomeId} for update
    `;
    const currentPosition = numeric(position.shareQuantity);
    const quantities = outcomes.map((outcome) => numeric(outcome.quantity));
    const liquidity = numeric(market.liquidityParameter);
    let signedShares: number;
    try {
      if (input.kind === "buy_budget") {
        const pricingBudget = Math.max(input.amount - 0.000001, input.amount * (1 - 1e-10));
        signedShares = floorShares(sharesForBudget(quantities, outcomeIndex, pricingBudget, liquidity));
      } else {
        signedShares = floorShares(input.amount) * (input.kind === "sell_shares" ? -1 : 1);
      }
    } catch {
      return reject("NUMERIC_LIMIT");
    }
    if (!Number.isFinite(signedShares) || Math.abs(signedShares) < 1 / SHARE_SCALE) return reject("INVALID_QUANTITY");
    if (signedShares < 0 && currentPosition + signedShares < -1 / SHARE_SCALE) return reject("INSUFFICIENT_SHARES");

    const roles = await tx<{ role: string }[]>`
      select role from market_role_assignments
      where market_id = ${market.id} and condition_version = ${market.conditionVersion}
        and user_id = ${userId} and effective_from <= now()
        and (effective_until is null or effective_until > now())
    `;
    const isController = roles.some(({ role }) => role === "outcome_controller");
    const isInformationInsider = roles.some(({ role }) => role === "information_insider");
    if (signedShares > 0 && isController && market.tradingRule === "subject_allowed_outcomes") {
      const allowed = Array.isArray(market.restrictionConfig.allowedOutcomeIds)
        ? market.restrictionConfig.allowedOutcomeIds.filter((id): id is string => typeof id === "string")
        : [];
      if (!allowed.includes(input.outcomeId)) return reject("RULE_RESTRICTED_OUTCOME");
    }

    const allPositions = await tx<{ outcomeId: string; shareQuantity: string }[]>`
      select outcome_id as "outcomeId", share_quantity as "shareQuantity"
      from positions where user_id = ${userId} and market_id = ${market.id} for update
    `;
    if (isController && market.tradingRule === "position_cap") {
      const cap = Number(market.restrictionConfig.maxPayoutExposure);
      if (!Number.isFinite(cap) || cap < 0) throw new Error("Position-cap condition has invalid configuration.");
      const prospective = new Map(allPositions.map((item) => [item.outcomeId, numeric(item.shareQuantity)]));
      prospective.set(input.outcomeId, currentPosition + signedShares);
      if (Math.max(...prospective.values(), 0) > cap + 1 / SHARE_SCALE) return reject("POSITION_CAP");
    }

    let quote;
    try {
      quote = quoteShareTrade(quantities, outcomeIndex, signedShares, liquidity);
    } catch {
      return reject("NUMERIC_LIMIT");
    }
    const settlement = settleLmsrCost(quote.cost);
    const balanceBefore = numeric(wallet.availableBalance);
    const balanceAfter = balanceBefore + settlement.walletDelta;
    if (balanceAfter < -0.0000001) return reject("INSUFFICIENT_BALANCE");
    const positionAfter = Math.max(0, currentPosition + signedShares);

    const [maker] = await tx<{
      cashCollected: string; subsidyLimit: string;
    }[]>`
      select cash_collected as "cashCollected", subsidy_limit as "subsidyLimit"
      from market_maker_accounts where market_id = ${market.id} for update
    `;
    const cashCollected = numeric(maker.cashCollected) + settlement.chargedCost;
    const maximumPayoutLiability = Math.max(...quote.afterQuantities, 0);
    const subsidyUsed = Math.max(0, maximumPayoutLiability - cashCollected);
    if (subsidyUsed > numeric(maker.subsidyLimit) + 0.00001) {
      throw new Error("LMSR subsidy invariant violated.");
    }

    await tx`update market_outcomes set quantity = ${quote.afterQuantities[outcomeIndex]} where id = ${input.outcomeId}`;
    await tx`update wallets set available_balance = ${Math.max(0, balanceAfter)} where user_id = ${userId}`;
    await tx`
      update positions set share_quantity = ${positionAfter}
      where user_id = ${userId} and outcome_id = ${input.outcomeId}
    `;
    await tx`
      update market_maker_accounts set cash_collected = ${cashCollected},
        maximum_payout_liability = ${maximumPayoutLiability}, subsidy_used = ${subsidyUsed}
      where market_id = ${market.id}
    `;
    await tx`update markets set first_traded_at = coalesce(first_traded_at, now()) where id = ${market.id}`;

    const occurredAtIso = (input.occurredAt ?? new Date()).toISOString();
    const [trade] = await tx<{ id: string }[]>`
      insert into trades (
        idempotency_key, user_id, market_id, outcome_id, signed_shares, wallet_cash_delta,
        raw_lmsr_cost, quantities_before, quantities_after, prices_before, prices_after,
        position_after, balance_after, condition_version, trading_rule_at_execution,
        disclosure_policy_at_execution, market_category_at_execution,
        experiment_condition_at_execution, experiment_version_at_execution,
        trader_was_outcome_controller, trader_was_information_insider, liquidity_parameter,
        occurred_at
      ) values (
        ${input.idempotencyKey}, ${userId}, ${market.id}, ${input.outcomeId}, ${signedShares},
        ${settlement.walletDelta}, ${quote.cost}, ${tx.json(quantities)}, ${tx.json(quote.afterQuantities)},
        ${tx.json(quote.beforePrices)}, ${tx.json(quote.afterPrices)}, ${positionAfter}, ${Math.max(0, balanceAfter)},
        ${market.conditionVersion}, ${market.tradingRule}, ${market.disclosurePolicy}, ${market.marketCategory},
        ${market.experimentCondition}, ${market.experimentVersion}, ${isController}, ${isInformationInsider}, ${liquidity},
        ${occurredAtIso}
      ) returning id
    `;
    const conditionSnapshot = {
      version: market.conditionVersion, tradingRule: market.tradingRule,
      disclosurePolicy: market.disclosurePolicy, experimentCondition: market.experimentCondition,
      experimentVersion: market.experimentVersion, isController, isInformationInsider,
    };
    await tx`
      insert into trade_attempts (
        request_id, idempotency_key, user_id, market_id, outcome_id, requested_action,
        requested_amount, result, trade_id, condition_snapshot, occurred_at
      ) values (
        ${requestId}, ${input.idempotencyKey}, ${userId}, ${market.id}, ${input.outcomeId},
        ${input.kind}, ${input.amount}, 'accepted', ${trade.id}, ${tx.json(conditionSnapshot)},
        ${occurredAtIso}
      )
    `;
    await tx`
      insert into research_events (
        event_type, actor_user_id, market_id, trade_id, condition_version, correlation_id, payload, occurred_at
      ) values (
        'trade.completed', ${userId}, ${market.id}, ${trade.id}, ${market.conditionVersion}, ${requestId},
        ${tx.json({
          outcomeId: input.outcomeId, signedShares, rawCost: quote.cost,
          walletDelta: settlement.walletDelta, balanceAfter: Math.max(0, balanceAfter), positionAfter,
          pricesBefore: quote.beforePrices, pricesAfter: quote.afterPrices,
          marketMaker: { cashCollected, maximumPayoutLiability, subsidyUsed, subsidyLimit: numeric(maker.subsidyLimit) },
          ...conditionSnapshot,
        })},
        ${occurredAtIso}
      )
    `;
    return {
      accepted: true as const, tradeId: trade.id, shares: signedShares,
      walletDelta: settlement.walletDelta, balanceAfter: Math.max(0, balanceAfter), pricesAfter: quote.afterPrices,
    };
  });
}
