"use client";

import { useActionState, useEffect, useMemo, useState } from "react";
import { tradeAction, type TradeActionState } from "@/app/actions/trades";
import { quoteShareTrade, sharesForBudget } from "@/lib/lmsr";

type Outcome = { id: string; label: string; quantity: number; price: number; position: number };
const CHIPS = [10, 50, 100, 250];

export function TradePanel({ marketId, outcomes, liquidity, balance, disabled }: {
  marketId: string; outcomes: Outcome[]; liquidity: number; balance: number; disabled: boolean;
}) {
  const [state, action, pending] = useActionState<TradeActionState, FormData>(tradeAction, { accepted: null });
  const [outcomeId, setOutcomeId] = useState(outcomes[0]?.id ?? "");
  const [selling, setSelling] = useState(false);
  const [amount, setAmount] = useState("50");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  useEffect(() => { setIdempotencyKey(crypto.randomUUID()); }, []);
  useEffect(() => { if (state.accepted) setIdempotencyKey(crypto.randomUUID()); }, [state]);
  const selectedIndex = Math.max(0, outcomes.findIndex((outcome) => outcome.id === outcomeId));
  const selected = outcomes[selectedIndex];
  const kind = selling ? "sell_shares" : "buy_budget";
  const estimate = useMemo(() => {
    const numericAmount = Number(amount);
    if (!selected || !Number.isFinite(numericAmount) || numericAmount <= 0) return null;
    try {
      const quantities = outcomes.map((outcome) => outcome.quantity);
      const signedShares = selling
        ? -numericAmount
        : sharesForBudget(quantities, selectedIndex, numericAmount, liquidity);
      const quote = quoteShareTrade(quantities, selectedIndex, signedShares, liquidity);
      const shares = Math.abs(quote.shareDelta);
      return {
        shares,
        cost: Math.abs(quote.cost),
        average: shares ? Math.abs(quote.cost / quote.shareDelta) : 0,
        before: quote.beforePrices[selectedIndex],
        after: quote.afterPrices[selectedIndex],
      };
    } catch {
      return null;
    }
  }, [amount, liquidity, outcomes, selected, selectedIndex, selling]);

  return (
    <aside className="trade-card" title={`Available TI$ ${balance.toFixed(2)}`}>
      <h2>Make a trade</h2>
      <div className="trade-switch" role="group" aria-label="Trade side">
        <button type="button" aria-pressed={!selling} onClick={() => setSelling(false)}>Buy</button>
        <button type="button" aria-pressed={selling} onClick={() => setSelling(true)}>Sell</button>
      </div>
      <div className="trade-outcomes">
        {outcomes.map((outcome) => (
          <button type="button" key={outcome.id} aria-pressed={outcome.id === outcomeId} onClick={() => setOutcomeId(outcome.id)}>
            <span>{outcome.label}</span>
            <strong>{Math.round(outcome.price * 100)}%</strong>
          </button>
        ))}
      </div>
      <form action={action}>
        <input type="hidden" name="marketId" value={marketId} />
        <input type="hidden" name="outcomeId" value={outcomeId} />
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        <label htmlFor="trade-amount">{selling ? "Shares to sell" : "Amount to spend"}</label>
        <div className="trade-amount">
          {!selling && <span>TI$</span>}
          <input id="trade-amount" name="amount" inputMode="decimal" min="0.000001" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} />
          {!selling && <span className="trade-amount-unit">TI$</span>}
        </div>
        <div className="trade-chips">
          {CHIPS.map((chip) => (
            <button key={chip} type="button" onClick={() => setAmount(String(chip))}>{selling ? chip : `TI$${chip}`}</button>
          ))}
        </div>
        <div className="trade-quote">
          <div><span>{selling ? "Shares sold" : "Shares received"}</span><strong>{estimate ? `${estimate.shares.toFixed(1)} ${selected?.label ?? ""}` : "—"}</strong></div>
          <div><span>{selling ? "Proceeds" : "Average price"}</span><strong>{estimate ? `TI$ ${(selling ? estimate.cost : estimate.average).toFixed(2)}` : "—"}</strong></div>
          <div><span>New {selected?.label ?? "outcome"} chance</span><strong>{estimate ? `${Math.round(estimate.before * 100)}% → ${Math.round(estimate.after * 100)}%` : "—"}</strong></div>
          <div><span>Payout if {selected?.label ?? "it"}</span><strong>{estimate ? `TI$ ${(selling ? Math.max(0, (selected?.position ?? 0) - estimate.shares) : estimate.shares).toFixed(2)}` : "—"}</strong></div>
        </div>
        {state.accepted === false && <p className="trade-alert" role="alert">{state.message}</p>}
        {state.accepted === true && <p className="trade-ok" role="status">Trade complete.</p>}
        <button className="trade-submit" type="submit" disabled={pending || disabled || !idempotencyKey}>
          {disabled ? "Trading closed" : pending ? "Executing…" : selling ? `Sell ${selected?.label ?? ""}` : `Buy ${selected?.label ?? ""} at TI $ ${Number(amount || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
        </button>
      </form>
    </aside>
  );
}
