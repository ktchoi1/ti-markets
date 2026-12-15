"use server";

import { revalidatePath } from "next/cache";
import { requireConsentedUser } from "@/lib/auth/guards";
import { executeTrade, type TradeResult } from "@/lib/trading/service";

export type TradeActionState = TradeResult | { accepted: null; message?: string };

export async function tradeAction(_state: TradeActionState, formData: FormData): Promise<TradeActionState> {
  const user = await requireConsentedUser();
  const marketId = String(formData.get("marketId") ?? "");
  const result = await executeTrade(user.id, {
    marketId,
    outcomeId: String(formData.get("outcomeId") ?? ""),
    kind: String(formData.get("kind") ?? "buy_budget") as "buy_shares" | "buy_budget" | "sell_shares",
    amount: Number(formData.get("amount")),
    idempotencyKey: String(formData.get("idempotencyKey") ?? ""),
  });
  if (result.accepted) revalidatePath(`/markets/${marketId}`);
  return result;
}
