import { createMarketAction } from "@/app/actions/markets";
import { AppShell } from "@/components/app-shell";
import { MarketCreator } from "@/components/market-creator";
import { requireConsentedUser } from "@/lib/auth/guards";
import { siteDateTimeInputValue } from "@/lib/time";

export const dynamic = "force-dynamic";

export default async function NewMarketPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const user = await requireConsentedUser();
  const { error } = await searchParams;
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const defaultClose = siteDateTimeInputValue(tomorrow);
  return (
    <AppShell user={user} section="markets">
      <MarketCreator action={createMarketAction} defaultClose={defaultClose} error={error} />
    </AppShell>
  );
}
