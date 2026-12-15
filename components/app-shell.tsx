import Link from "next/link";
import { logout } from "@/app/actions/auth";
import type { SessionUser } from "@/lib/auth/session";
import { initials } from "@/lib/markets/format";
import { MarketSearch } from "@/components/market-search";

const NAV = [
  { href: "/markets", label: "Markets", id: "markets" },
  { href: "/portfolio", label: "Portfolio", id: "portfolio" },
  { href: "/leaderboard", label: "Leaderboard", id: "leaderboard" },
] as const;

export function AppShell({
  user,
  children,
  section,
  query = "",
  view,
  showSearch = true,
}: {
  user: SessionUser;
  children: React.ReactNode;
  section?: "markets" | "portfolio" | "leaderboard" | "admin";
  query?: string;
  view?: string;
  showSearch?: boolean;
}) {
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <nav className="topnav" aria-label="Primary">
            {NAV.map((item) => (
              <Link key={item.id} href={item.href} aria-current={section === item.id ? "page" : undefined}>{item.label}</Link>
            ))}
            {user.isAdmin ? <Link href="/admin" aria-current={section === "admin" ? "page" : undefined}>Admin</Link> : null}
          </nav>
          <div className="topbar-spacer" />
          {showSearch ? <MarketSearch query={query} view={view} /> : null}
          <details className="account-menu">
            <summary aria-label={`${user.displayName} account`}>{initials(user.displayName)}</summary>
            <div className="account-menu-panel">
              <p>{user.displayName}</p>
              <form action={logout}><button type="submit">Log out</button></form>
            </div>
          </details>
        </div>
      </header>
      {children}
    </>
  );
}
