import { disputeAction } from "@/app/actions/proposals";
import { flagDescriptions } from "@/lib/evidence/flags";
import type { ProposalView } from "@/lib/resolution/proposals";
import { SITE_TIME_ZONE } from "@/lib/time";

const dateTime = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: SITE_TIME_ZONE });

/** A proposed resolution, its evidence and disputes. Admins see names; members see disputes anonymously. */
export function ProposalCard({ proposal, showNames, dispute }: {
  proposal: ProposalView;
  showNames: boolean;
  dispute?: { marketId: string; canDispute: boolean };
}) {
  const evidence = proposal.evidence;
  const flags = evidence ? evidence.flags : ["no_evidence"];
  return (
    <div className="proposal-card">
      <p className="proposal-headline">
        <strong>Proposed: {proposal.outcomeLabel}</strong>
        {" "}by {proposal.proposerName} · {dateTime.format(proposal.proposedAt)}
      </p>
      <p className="proposal-statement">{proposal.statement}</p>

      {evidence ? (
        <a className="proposal-evidence" href={`/api/evidence/${evidence.id}`} target="_blank" rel="noreferrer">
          {evidence.previewable ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`/api/evidence/${evidence.id}`} alt="Evidence photo" />
          ) : null}
          <span>
            View photo · {evidence.captureMethod === "camera" ? "taken in app" : "uploaded file"}
            {evidence.metadata.capturedAt ? ` · captured ${dateTime.format(new Date(evidence.metadata.capturedAt))}` : ""}
          </span>
        </a>
      ) : null}

      {flags.length ? (
        <ul className="proposal-flags">
          {flags.map((flag) => <li key={flag}>{flagDescriptions[flag] ?? flag}</li>)}
        </ul>
      ) : null}

      <p className="proposal-window">
        {proposal.windowOpen
          ? `Open for disputes until ${dateTime.format(proposal.disputeClosesAt)}.`
          : `Dispute window closed ${dateTime.format(proposal.disputeClosesAt)}.`}
        {" "}{proposal.disputes.length} {proposal.disputes.length === 1 ? "dispute" : "disputes"}.
      </p>

      {proposal.disputes.length ? (
        <ul className="proposal-disputes">
          {proposal.disputes.map((item) => (
            <li key={item.id}>
              <strong>{showNames ? item.submitterName : "A trader"}:</strong> {item.reason}
              <small> · {dateTime.format(item.submittedAt)}</small>
            </li>
          ))}
        </ul>
      ) : null}

      {dispute?.canDispute ? (
        <form action={disputeAction} className="proposal-form">
          <input type="hidden" name="marketId" value={dispute.marketId} />
          <input type="hidden" name="proposalId" value={proposal.id} />
          <label className="proposal-field">
            <span>Disagree? Dispute this proposal</span>
            <textarea name="reason" rows={2} minLength={5} maxLength={2000} required placeholder="Why is this wrong?" />
          </label>
          <button className="proposal-submit secondary" type="submit">Submit dispute</button>
        </form>
      ) : null}
    </div>
  );
}
