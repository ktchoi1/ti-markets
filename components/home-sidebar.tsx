import Link from "next/link";
import type { LeaderboardEntry } from "@/lib/markets/service";
import { formatBalance, formatSignedTi, formatTi } from "@/lib/markets/format";

export function BalanceCard({ balance, positionsValue, pnl }: { balance: number; positionsValue: number; pnl: number }) {
  return (
    <section className="side-card">
      <p className="side-label">Balance</p>
      <p className="balance-amount">{formatBalance(balance)}</p>
      <div className="balance-stats">
        <div className="stat-row">
          <span>In positions</span>
          <span className="num">{formatTi(positionsValue, 2)}</span>
        </div>
        <div className="stat-row">
          <span>Resolved P/L</span>
          <span className={pnl < 0 ? "num down" : "num up"}>{formatSignedTi(pnl, 2)}</span>
        </div>
      </div>
      <Link className="create-market" href="/markets/new">Create market</Link>
    </section>
  );
}

export function LeaderboardCard({ entries, userId }: { entries: LeaderboardEntry[]; userId: string }) {
  const preview = entries.slice(0, 3);
  const you = entries.find((entry) => entry.userId === userId);
  const rows = you && you.rank > 3 ? [...preview, you] : preview;
  return (
    <section className="side-card leaderboard-card">
      <div className="side-head">
        <h2>Leaderboard</h2>
        <Link href="/leaderboard">See all</Link>
      </div>
      {rows.length ? rows.map((entry) => {
        const isYou = entry.userId === userId;
        return (
          <div className={isYou ? "lb-row you" : "lb-row"} key={entry.userId}>
            <span className="lb-rank">{entry.rank}</span>
            <span>{isYou ? "You" : entry.displayName}</span>
            <span className={entry.pnl < 0 ? "lb-pnl down" : "lb-pnl"}>{formatSignedTi(entry.pnl, 0)}</span>
          </div>
        );
      }) : <p className="side-label">No traders yet.</p>}
    </section>
  );
}
