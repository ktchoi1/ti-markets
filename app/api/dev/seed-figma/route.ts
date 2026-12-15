import { NextResponse } from "next/server";
import { seedFigmaDemo } from "@/lib/demo/figma-seed";
import { mockAuthIsEnabled } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

function seedAuthorized(request: Request): boolean {
  if (mockAuthIsEnabled()) return true;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const cronSecret = process.env.CRON_SECRET?.trim();
  const auth = request.headers.get("authorization");
  if (!auth?.startsWith("Bearer ")) return false;
  const token = auth.slice("Bearer ".length).trim();
  return Boolean((serviceKey && token === serviceKey) || (cronSecret && token === cronSecret));
}

export async function POST(request: Request) {
  if (!seedAuthorized(request)) {
    return NextResponse.json({ error: "Demo seeding is disabled." }, { status: 403 });
  }
  const url = new URL(request.url);
  const force = url.searchParams.get("force") === "1";
  const phaseParam = url.searchParams.get("phase");
  const phase =
    phaseParam === "users" || phaseParam === "market" || phaseParam === "balances" || phaseParam === "all"
      ? phaseParam
      : "all";
  const marketIndexRaw = url.searchParams.get("marketIndex");
  const tradeIndexRaw = url.searchParams.get("tradeIndex");
  const marketIndex = marketIndexRaw == null ? undefined : Number(marketIndexRaw);
  const tradeIndex = tradeIndexRaw == null ? undefined : Number(tradeIndexRaw);
  try {
    const result = await seedFigmaDemo({
      force,
      phase,
      marketIndex: Number.isFinite(marketIndex) ? marketIndex : undefined,
      tradeIndex: Number.isFinite(tradeIndex) ? tradeIndex : undefined,
    });
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Seed failed.";
    console.error("Figma demo seed failed", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function GET(request: Request) {
  return POST(request);
}
