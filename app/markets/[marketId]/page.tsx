import Link from "next/link";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { MarketChat } from "@/components/market-chat";
import { PriceChart } from "@/components/price-chart";
import { ProposalCard } from "@/components/proposal-card";
import { ProposeResolutionForm } from "@/components/propose-resolution-form";
import { TradePanel } from "@/components/trade-panel";
import { requireConsentedUser } from "@/lib/auth/guards";
import { listMessages } from "@/lib/chat/service";
import { formatSignedTi, formatTi, marketCloseText } from "@/lib/markets/format";
import { addInitialPricePoint } from "@/lib/markets/chart";
import { getMarket } from "@/lib/markets/service";
import { disputeWindowMinutes, getProposal, resolutionPermissions } from "@/lib/resolution/proposals";
import { SITE_TIME_ZONE } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function MarketPage({ params, searchParams }: {
  params: Promise<{ marketId: string }>;
  searchParams: Promise<{ notice?: string; resolutionError?: string }>;
}) {
  const user = await requireConsentedUser();
  const { marketId } = await params;
  const chatServerTime = new Date().toISOString();
  const [market, proposal, permissions, chatMessages] = await Promise.all([
    getMarket(marketId, user.id),
    getProposal(marketId),
    resolutionPermissions(user.id, marketId),
    listMessages(marketId, { id: user.id, isAdmin: user.isAdmin }),
  ]);
  if (!market) notFound();
  const { notice, resolutionError } = await searchParams;
  const chat = (
    <MarketChat
      marketId={market.id}
      initialMessages={chatMessages}
      initialServerTime={chatServerTime}
      isAdmin={user.isAdmin}
      viewerKey={user.displayName}
    />
  );
  const closed = market.status !== "open" || market.tradingClosesAt <= new Date();
  const leadIndex = Math.max(0, market.outcomes.findIndex((outcome) => outcome.label.toLocaleLowerCase() === "yes"));
  const lead = market.outcomes[leadIndex];
  const historyPoints = market.history
    .filter((item) => Number.isFinite(item.pricesAfter[leadIndex]))
    .map((item) => ({ t: new Date(item.occurredAt).getTime(), price: item.pricesAfter[leadIndex] }));
  const points = addInitialPricePoint(
    new Date(market.createdAt).getTime(),
    1 / market.outcomes.length,
    historyPoints,
  );
  const resolvedLabel = market.outcomes.find((outcome) => outcome.id === market.resolvedOutcomeId)?.label;
  const settled = market.status === "resolved" || market.status === "voided";
  // Trade times recorded for resolved and cancelled (voided) markets are unreliable, so they are not shown.
  const hideTradeTimes = settled;
  // Before payout, a settled position is worth exactly what it will pay: 1 per winning share,
  // or the pending net-cost refund for a voided market. After payout, positions are zero.
  const positionValue = market.status === "voided"
    ? (market.paidOut ? 0 : Math.max(0, -market.viewerCashDelta))
    : market.outcomes.reduce((sum, outcome) => sum + outcome.position
      * (market.status === "resolved" ? (outcome.id === market.resolvedOutcomeId ? 1 : 0) : outcome.price), 0);
  const pnl = positionValue + market.viewerCashDelta + market.viewerPayout;
  const statusText = market.status === "resolved" ? `Resolved: ${resolvedLabel ?? "—"}`
    : market.status === "voided" ? "Voided" : closed ? "Closed" : "Open";
  const held = market.outcomes.filter((outcome) => outcome.position > 0);
  const closeText = marketCloseText(market);

  return (
    <AppShell user={user} section="markets">
      <div className="detail">
        <div className="detail-main">
          <Link className="detail-back" href="/markets">‹ All markets</Link>
          <div className="detail-kicker">
            <span className="status-pill">{statusText}</span>
            {market.maxPosition != null && <span className="cap-pill">Max position: {Math.round(market.maxPosition)}</span>}
            {closeText ? <span className="detail-meta">{closeText}</span> : null}
          </div>
          <h1>{market.question}</h1>
          <PriceChart
            label={lead.label}
            points={points}
            current={lead.price}
            generatedAt={Date.now()}
            endedAt={closed ? market.tradingClosesAt.getTime() : null}
            hideTimes={hideTradeTimes}
          />
          <div className="detail-lower">
            <section className="info-card">
              <h2>Your position</h2>
              <div className="position-grid">
                <div><span>Shares</span><strong>{held.length ? held.map((outcome) => `${trimShares(outcome.position)} ${outcome.label}`).join(", ") : "0"}</strong></div>
                <div><span>Value</span><strong>{formatTi(positionValue, 2)}</strong></div>
                <div><span>P/L</span><strong className={pnl < 0 ? "down" : "up"}>{formatSignedTi(pnl, 2)}</strong></div>
              </div>
              {settled && (
                <p className="settlement-note">
                  {market.paidOut
                    ? `${market.status === "voided" ? "Refunded" : "Paid out"} ${formatTi(market.viewerPayout, 2)} to your wallet.`
                    : `${market.status === "voided" ? "Market voided" : `Resolved ${resolvedLabel ?? ""}`}. Payout pending.`}
                </p>
              )}
              {market.resolutionCriteria && <p>{market.resolutionCriteria}</p>}
            </section>
            <section className="info-card">
              <div className="info-head">
                <h2>Recent trades</h2>
                <span>{formatTi(market.volume)} vol</span>
              </div>
              {market.feed.length ? market.feed.slice(0, 4).map((trade) => (
                <div className="trade-row" key={trade.id}>
                  <span>{firstName(trade.traderName)} {trade.signedShares < 0 ? "sold" : "bought"} <b>{trade.outcomeLabel}</b></span>
                  <span>{formatTi(Math.abs(trade.walletDelta))}{hideTradeTimes ? null : ` · ${ago(trade.occurredAt)}`}</span>
                </div>
              )) : <p className="quiet">No visible trades yet.</p>}
            </section>
          </div>
          {!closed && chat}
          <section className="info-card resolution-card" aria-labelledby="resolution-title">
            <h2 id="resolution-title">Resolution</h2>
            {notice === "disputed" && <p className="trade-ok" role="status">Dispute submitted. An admin will review it.</p>}
            {resolutionError && <p className="trade-alert" role="alert">{resolutionError}</p>}
            {!closed ? (
              <p className="quiet">
                Trading closes {new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: SITE_TIME_ZONE }).format(market.tradingClosesAt)}.
                {" "}After that, anyone who traded in this market can propose the result here and attach a photo as evidence.
              </p>
            ) : proposal ? (
              <ProposalCard proposal={proposal} showNames={user.isAdmin} dispute={{ marketId: market.id, canDispute: permissions.canDispute }} />
            ) : permissions.canPropose ? (
              <ProposeResolutionForm
                marketId={market.id}
                outcomes={market.outcomes.map(({ id, label }) => ({ id, label }))}
                disputeWindow={durationText(disputeWindowMinutes())}
              />
            ) : (
              <p className="quiet">{settled ? "This market was resolved by an admin." : "Trading has closed. Waiting for a trader to propose the result."}</p>
            )}
          </section>
          {closed && chat}
        </div>
        <TradePanel marketId={market.id} outcomes={market.outcomes} liquidity={market.liquidityParameter} balance={market.balance} disabled={closed} />
      </div>
    </AppShell>
  );
}

function durationText(minutes: number): string {
  if (minutes < 60) return `${Math.round(minutes)} ${Math.round(minutes) === 1 ? "minute" : "minutes"}`;
  const hours = Math.round(minutes / 60);
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

function trimShares(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

function ago(date: Date): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}
