import { finalizeUndisputedAction, payoutAction, resolveMarketAction } from "@/app/actions/resolution";
import { ProposalCard } from "@/components/proposal-card";
import { formatTi } from "@/lib/markets/format";
import type { ProposalView } from "@/lib/resolution/proposals";
import type { ResolutionState } from "@/lib/resolution/service";
import { SITE_TIME_ZONE } from "@/lib/time";

const notices: Record<string, string> = {
  closed: "Trading closed.",
  schedule: "Trading schedule updated.",
  resolved: "Resolution saved. Check the payouts below, then pay out.",
  paid: "Payout complete. Wallets have been credited.",
  cancelled: "Market cancelled and refunds paid.",
};

const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: SITE_TIME_ZONE });

export function ResolutionPanel({ marketId, state, proposal, notice, error }: {
  marketId: string;
  state: ResolutionState;
  proposal: ProposalView | null;
  notice?: string;
  error?: string;
}) {
  const latest = state.decisions[0];
  const resolved = state.status === "resolved" || state.status === "voided";
  const awaitingDisputes = state.status === "pending_resolution" && proposal?.windowOpen === true;
  const canFinalize = state.status === "pending_resolution" && proposal != null && !proposal.windowOpen
    && proposal.disputes.length === 0;
  const outcomeLabel = (outcomeId: string | null) =>
    outcomeId ? state.outcomes.find((outcome) => outcome.id === outcomeId)?.label ?? "Unknown" : "Void";
  const total = state.entries.reduce((sum, entry) => sum + entry.walletDelta, 0);
  const recipients = state.entries.filter((entry) => entry.walletDelta > 0).length;

  return (
    <section className="admin-section resolution-panel" aria-labelledby="resolution-heading">
      <h2 id="resolution-heading">Resolution & payout</h2>
      {notice && notices[notice] ? <p className="admin-ok">{notices[notice]}</p> : null}
      {error ? <p className="admin-warn" role="alert">{error}</p> : null}

      {proposal ? <ProposalCard proposal={proposal} showNames /> : null}

      {awaitingDisputes ? (
        <p className="admin-note">Waiting for the dispute window to close before this market can be decided. If someone disputes, you can decide right away.</p>
      ) : null}

      {canFinalize ? (
        <form action={finalizeUndisputedAction} className="admin-form">
          <input type="hidden" name="marketId" value={marketId} />
          <p className="admin-note">No one disputed this proposal. Finalizing records it as the resolution; you then review the payout below.</p>
          <button className="admin-submit" type="submit">Finalize as {proposal?.outcomeLabel}</button>
        </form>
      ) : null}

      {latest ? (
        <div className="resolution-status">
          <p>
            <strong>{latest.finalOutcomeId ? `Resolved: ${outcomeLabel(latest.finalOutcomeId)}` : "Voided (refund net cost)"}</strong>
            {" "}by {latest.decidedByName} · {dateTime.format(latest.createdAt)}
          </p>
          <p className="admin-note">{latest.rationale}</p>
          {state.decisions.length > 1 ? (
            <p className="admin-note">
              Earlier decisions: {state.decisions.slice(1).map((decision) =>
                `${outcomeLabel(decision.finalOutcomeId)} (${dateTime.format(decision.createdAt)})`).join(", ")}
            </p>
          ) : null}
        </div>
      ) : null}

      {state.tradingClosed && !state.payout && !awaitingDisputes ? (
        <form action={resolveMarketAction} className="admin-form">
          <input type="hidden" name="marketId" value={marketId} />
          <fieldset className="admin-fieldset">
            <legend>{latest ? "Change resolution" : canFinalize ? "Or decide differently" : "Winning outcome"}</legend>
            {state.outcomes.map((outcome) => (
              <label key={outcome.id} className="admin-check">
                <input type="radio" name="outcomeId" value={outcome.id} defaultChecked={latest?.finalOutcomeId === outcome.id} />
                {outcome.label}
              </label>
            ))}
            <label className="admin-check">
              <input type="radio" name="outcomeId" value="void" defaultChecked={latest != null && latest.finalOutcomeId == null} />
              <span>Void<small>Cancels the market and refunds what each trader put in, net of sales.</small></span>
            </label>
          </fieldset>
          <label className="admin-reason">
            <span>Reason (shown in the audit log)</span>
            <textarea name="rationale" rows={2} required minLength={5} placeholder="e.g. NOAA reported 0.3 in of rain on campus Saturday." />
          </label>
          <button className="admin-submit" type="submit">{latest ? "Save corrected resolution" : "Resolve market"}</button>
        </form>
      ) : null}

      {resolved && latest ? (
        <div className="resolution-payouts">
          <h3>{state.payout ? `Paid out ${dateTime.format(state.payout.paidAt)}` : "Payout preview"}</h3>
          <div className="admin-board payout-board" role="table" aria-label="Payouts">
            <div className="admin-board-head" role="row">
              <span role="columnheader">Trader</span>
              <span role="columnheader">Shares settled</span>
              <span role="columnheader">{state.payout ? "Paid" : "Will receive"}</span>
            </div>
            {state.entries.length ? state.entries.map((entry) => (
              <div className="admin-board-row static" role="row" key={entry.userId}>
                <span role="cell" className="market-name">{entry.displayName}</span>
                <span role="cell" className="num">
                  {Object.entries(entry.positionDelta)
                    .map(([outcomeId, shares]) => `${Math.abs(shares).toFixed(2)} ${outcomeLabel(outcomeId)}`)
                    .join(", ") || "—"}
                </span>
                <span role="cell" className="num">{formatTi(entry.walletDelta, 2)}</span>
              </div>
            )) : <p className="board-empty">No one holds a position in this market.</p>}
          </div>
          <p className="admin-note">{formatTi(total, 2)} to {recipients} {recipients === 1 ? "trader" : "traders"}.</p>

          {!state.payout ? (
            <form action={payoutAction} className="admin-form">
              <input type="hidden" name="marketId" value={marketId} />
              <label className="admin-check">
                <input type="checkbox" name="confirm" required />
                I&apos;ve checked the resolution and these amounts. Payouts cannot be undone.
              </label>
              <button className="admin-submit" type="submit">Pay out {formatTi(total, 2)}</button>
            </form>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
