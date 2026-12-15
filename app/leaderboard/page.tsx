import Link from "next/link";
import { AppShell } from "@/components/app-shell";
import { requireConsentedUser } from "@/lib/auth/guards";
import { formatSignedTi, initials, shortName } from "@/lib/markets/format";
import { getLeaderboardPage, type LeaderboardPeriod, type LeaderboardRow } from "@/lib/markets/service";

export const dynamic = "force-dynamic";

const PERIODS = [
  { id: "week", label: "This week" },
  { id: "month", label: "This month" },
] as const;

function parsePeriod(value: string | undefined): LeaderboardPeriod {
  return PERIODS.some((period) => period.id === value) ? value as LeaderboardPeriod : "month";
}

export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const user = await requireConsentedUser();
  const { period: rawPeriod } = await searchParams;
  const period = parsePeriod(rawPeriod);
  const board = await getLeaderboardPage(user.id, period);
  const listed = board.rows.slice(0, 5);

  return (
    <AppShell user={user} section="leaderboard" showSearch={false}>
      <div className="leaderboard-page">
        <div className="lb-panel">
          <div className="lb-hero">
            <h1>Leaderboard</h1>
            <div className="lb-period" role="tablist" aria-label="Leaderboard period">
              {PERIODS.map((item) => (
                <Link
                  key={item.id}
                  href={item.id === "month" ? "/leaderboard" : `/leaderboard?period=${item.id}`}
                  role="tab"
                  aria-selected={period === item.id}
                >{item.label}</Link>
              ))}
            </div>
          </div>
          <p className="lb-sub">Ranked by profit from resolved markets.</p>

          <div className="lb-table" role="table" aria-label="Leaderboard">
            <div className="lb-head" role="row">
              <span role="columnheader">Rank</span>
              <span role="columnheader">Member</span>
              <span role="columnheader">Trades</span>
              <span role="columnheader">Win rate</span>
              <span role="columnheader">Profit</span>
            </div>
            {listed.length ? listed.map((row) => (
              <LeaderRow key={row.userId} row={row} you={row.userId === user.id} />
            )) : <p className="board-empty">No traders yet.</p>}
          </div>
        </div>

        {board.you ? (
          <div className="lb-you" role="status" aria-label="Your ranking">
            <span className="lb-place mono">{board.you.rank}</span>
            <span className="lb-member">
              <span className="lb-avatar you">{initials(user.displayName)}</span>
              <span>You</span>
            </span>
            <span className="mono muted">{board.you.trades}</span>
            <span className="mono muted">{formatWinRate(board.you.winRate)}</span>
            <span className={`mono ${board.you.profit < 0 ? "down" : "up"}`}>{formatSignedTi(board.you.profit, 2)}</span>
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}

function LeaderRow({ row, you }: { row: LeaderboardRow; you: boolean }) {
  return (
    <div className="lb-table-row" role="row">
      <span role="cell" className={row.rank <= 3 ? "lb-place mono top" : "lb-place mono"}>{row.rank}</span>
      <span role="cell" className="lb-member">
        <span className="lb-avatar">{initials(row.displayName)}</span>
        <span className="market-name">{you ? "You" : shortName(row.displayName)}</span>
      </span>
      <span role="cell" className="mono muted">{row.trades}</span>
      <span role="cell" className="mono muted">{formatWinRate(row.winRate)}</span>
      <span role="cell" className={`mono ${row.profit < 0 ? "down" : "up"}`}>{formatSignedTi(row.profit, 2)}</span>
    </div>
  );
}

function formatWinRate(value: number | null): string {
  if (value == null) return "—";
  return `${Math.round(value * 100)}%`;
}
