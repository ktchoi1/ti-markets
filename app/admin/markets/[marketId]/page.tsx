import Link from "next/link";
import { notFound } from "next/navigation";
import { updateResearchSettingsAction } from "@/app/actions/admin";
import { AdminMarketControls } from "@/components/admin-market-controls";
import { AppShell } from "@/components/app-shell";
import { ResolutionPanel } from "@/components/resolution-panel";
import { requireAdmin } from "@/lib/auth/guards";
import { database } from "@/lib/db/client";
import { getProposal } from "@/lib/resolution/proposals";
import { getResolutionState } from "@/lib/resolution/service";

export const dynamic = "force-dynamic";

export default async function MarketAdminPage({ params, searchParams }: {
  params: Promise<{ marketId: string }>;
  searchParams: Promise<{ saved?: string; notice?: string; resolutionError?: string }>;
}) {
  const admin = await requireAdmin();
  const { marketId } = await params;
  const sql = database();
  const [market] = await sql<{
    question: string; firstTradedAt: Date | null; version: number; marketCategory: string;
    experimentCondition: string; experimentVersion: string; tradingRule: string;
    disclosurePolicy: string; experimentWeek: string | null; cohort: string | null;
    restrictionConfig: { allowedOutcomeIds?: string[]; maxPayoutExposure?: number };
  }[]>`
    select m.question, m.first_traded_at as "firstTradedAt", c.version,
      c.market_category as "marketCategory", c.experiment_condition as "experimentCondition",
      c.experiment_version as "experimentVersion", c.trading_rule as "tradingRule",
      c.disclosure_policy as "disclosurePolicy", c.experiment_week as "experimentWeek",
      c.cohort, c.restriction_config as "restrictionConfig"
    from markets m join market_condition_versions c on c.market_id = m.id and c.version = m.current_condition_version
    where m.id = ${marketId}
  `;
  const outcomes = await sql<{ id: string; label: string }[]>`
    select id, label from market_outcomes where market_id = ${marketId} order by display_order
  `;
  const users = await sql<{ id: string; displayName: string; email: string }[]>`
    select u.id, u.display_name as "displayName", i.email::text from users u
    join user_identities i on i.user_id = u.id where u.status = 'active' order by u.display_name
  `;
  const roles = await sql<{ userId: string; role: string }[]>`
    select r.user_id as "userId", r.role from market_role_assignments r join markets m on m.id = r.market_id
    where r.market_id = ${marketId} and r.condition_version = m.current_condition_version
  `;
  const resolution = await getResolutionState(marketId);
  const proposal = await getProposal(marketId);
  if (!market || !resolution) notFound();
  const { saved, notice, resolutionError } = await searchParams;
  const controllerIds = new Set(roles.filter(({ role }) => role === "outcome_controller").map(({ userId }) => userId));
  const insiderIds = new Set(roles.filter(({ role }) => role === "information_insider").map(({ userId }) => userId));
  const scheduleNotices = notice === "schedule" || notice === "closed" || notice === "cancelled" ? notice : undefined;
  const resolutionNotice = notice === "resolved" || notice === "paid" ? notice : undefined;

  return (
    <AppShell user={admin} section="admin" showSearch={false}>
      <div className="admin-page">
        <p className="admin-back"><Link href="/admin">← All markets</Link></p>
        <div className="portfolio-hero">
          <div>
            <p className="portfolio-meta">Admin-only · condition v{market.version}</p>
            <h1>{market.question}</h1>
          </div>
        </div>
        <AdminMarketControls
          marketId={marketId}
          status={resolution.status}
          tradingClosesAt={resolution.tradingClosesAt}
          tradingClosed={resolution.tradingClosed}
          paidOut={resolution.payout != null}
          notice={scheduleNotices}
          error={resolutionNotice ? undefined : resolutionError}
        />
        <form action={updateResearchSettingsAction} className="admin-form">
          <input type="hidden" name="marketId" value={marketId} />
          {saved ? <p className="admin-ok">New immutable condition version saved.</p> : null}
          {market.firstTradedAt ? <p className="admin-warn">Conditions are frozen. Saving requires an audited emergency change.</p> : null}

          <div className="admin-grid">
            <label><span>Category</span>
              <select name="marketCategory" defaultValue={market.marketCategory}>
                <option value="public">Public</option>
                <option value="outcome_controlled">Outcome-controlled</option>
                <option value="information_insider">Information-insider</option>
              </select>
            </label>
            <label><span>Trading rule</span>
              <select name="tradingRule" defaultValue={market.tradingRule}>
                <option value="unrestricted">Unrestricted</option>
                <option value="subject_allowed_outcomes">Subject permitted outcomes</option>
                <option value="position_cap">Payout-exposure cap</option>
              </select>
            </label>
            <label><span>Disclosure</span>
              <select name="disclosurePolicy" defaultValue={market.disclosurePolicy}>
                <option value="anonymous">Anonymous feed</option>
                <option value="named">Named feed</option>
                <option value="hidden">Hidden feed</option>
              </select>
            </label>
            <label><span>Condition</span><input name="experimentCondition" defaultValue={market.experimentCondition} /></label>
            <label><span>Experiment version</span><input name="experimentVersion" defaultValue={market.experimentVersion} /></label>
            <label><span>Week</span><input name="experimentWeek" defaultValue={market.experimentWeek ?? ""} /></label>
            <label><span>Cohort</span><input name="cohort" defaultValue={market.cohort ?? ""} /></label>
            <label><span>Max payout exposure</span><input name="maxPayoutExposure" type="number" min="0.01" step="0.01" defaultValue={market.restrictionConfig.maxPayoutExposure ?? ""} /></label>
          </div>

          <fieldset className="admin-fieldset">
            <legend>Outcomes subjects may buy</legend>
            {outcomes.map((outcome) => (
              <label key={outcome.id} className="admin-check">
                <input type="checkbox" name="allowedOutcomeIds" value={outcome.id} defaultChecked={market.restrictionConfig.allowedOutcomeIds?.includes(outcome.id)} />
                {outcome.label}
              </label>
            ))}
          </fieldset>

          <div className="admin-roles">
            <fieldset className="admin-fieldset">
              <legend>Outcome controllers</legend>
              {users.map((user) => (
                <label key={user.id} className="admin-check">
                  <input type="checkbox" name="controllerUserIds" value={user.id} defaultChecked={controllerIds.has(user.id)} />
                  <span>{user.displayName}<small>{user.email}</small></span>
                </label>
              ))}
            </fieldset>
            <fieldset className="admin-fieldset">
              <legend>Information insiders</legend>
              {users.map((user) => (
                <label key={user.id} className="admin-check">
                  <input type="checkbox" name="informationInsiderUserIds" value={user.id} defaultChecked={insiderIds.has(user.id)} />
                  <span>{user.displayName}<small>{user.email}</small></span>
                </label>
              ))}
            </fieldset>
          </div>

          {market.firstTradedAt ? (
            <fieldset className="admin-fieldset emergency">
              <label className="admin-check">
                <input type="checkbox" name="emergencyChange" />
                Audited emergency change
              </label>
              <label className="admin-reason">
                <span>Required reason</span>
                <textarea name="changeReason" rows={2} />
              </label>
            </fieldset>
          ) : null}

          <p className="admin-note">Creators receive no automatic role. Only the checked users receive market-specific research classifications.</p>
          <button className="admin-submit" type="submit">Save as new condition version</button>
        </form>
        <ResolutionPanel
          marketId={marketId}
          state={resolution}
          proposal={proposal}
          notice={resolutionNotice}
          error={scheduleNotices ? undefined : resolutionError}
        />

      </div>
    </AppShell>
  );
}
