import { cancelAndRefundAction, closeTradingAction, updateTradingClosesAction } from "@/app/actions/resolution";
import { SITE_TIME_ZONE, siteDateTimeInputValue } from "@/lib/time";

const dateTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: SITE_TIME_ZONE,
});


export function AdminMarketControls({
  marketId,
  status,
  tradingClosesAt,
  tradingClosed,
  paidOut,
  notice,
  error,
}: {
  marketId: string;
  status: string;
  tradingClosesAt: Date;
  tradingClosed: boolean;
  paidOut: boolean;
  notice?: string;
  error?: string;
}) {
  const notices: Record<string, string> = {
    schedule: "Trading schedule updated.",
    closed: "Trading closed.",
    cancelled: "Market cancelled and refunds paid.",
  };

  return (
    <section className="admin-section" aria-labelledby="schedule-heading">
      <h2 id="schedule-heading">Trading schedule & cancel</h2>
      {notice && notices[notice] ? <p className="admin-ok">{notices[notice]}</p> : null}
      {error ? <p className="admin-warn" role="alert">{error}</p> : null}
      <p className="admin-note">
        Current status: <strong>{status}</strong>. Trading ends {dateTime.format(tradingClosesAt)} ET
        {tradingClosed ? " (closed)" : ""}.
      </p>

      {!tradingClosed && status === "open" ? (
        <form action={updateTradingClosesAction} className="admin-form">
          <input type="hidden" name="marketId" value={marketId} />
          <label>
            <span>Trading ends (Eastern time)</span>
            <input
              name="tradingClosesAt"
              type="datetime-local"
              required
              defaultValue={siteDateTimeInputValue(tradingClosesAt)}
            />
          </label>
          <button className="admin-submit" type="submit">Save trading end time</button>
        </form>
      ) : null}

      {!tradingClosed && status === "open" ? (
        <form action={closeTradingAction} className="admin-form">
          <input type="hidden" name="marketId" value={marketId} />
          <button className="admin-submit secondary" type="submit">Close trading now</button>
        </form>
      ) : null}

      {!paidOut ? (
        <form action={cancelAndRefundAction} className="admin-form">
          <input type="hidden" name="marketId" value={marketId} />
          <label className="admin-reason">
            <span>Cancel market & refund traders</span>
            <textarea
              name="rationale"
              rows={2}
              required
              minLength={5}
              placeholder="e.g. Event cancelled; refund net stakes to traders."
            />
          </label>
          <p className="admin-note">
            This voids the market and returns each trader&apos;s net spend. Sale profits already taken out are kept.
          </p>
          <button className="admin-submit secondary" type="submit">Delete market & refund</button>
        </form>
      ) : (
        <p className="admin-note">This market is already paid out, so it cannot be cancelled again.</p>
      )}
    </section>
  );
}
