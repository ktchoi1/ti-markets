"use server";

import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/guards";
import { finalizeUndisputed } from "@/lib/resolution/proposals";
import {
  cancelAndRefundMarket,
  closeTradingNow,
  executePayout,
  resolveMarket,
  ResolutionError,
  updateTradingClosesAt,
} from "@/lib/resolution/service";
import { parseSiteDateTime } from "@/lib/time";

// redirect() works by throwing, so it must run outside the try/catch.
async function runResolutionStep(marketId: string, notice: string, step: () => Promise<unknown>): Promise<never> {
  let target = `/admin/markets/${marketId}?notice=${notice}`;
  try {
    await step();
  } catch (error) {
    if (!(error instanceof ResolutionError)) throw error;
    target = `/admin/markets/${marketId}?resolutionError=${encodeURIComponent(error.message)}`;
  }
  redirect(target);
}

export async function closeTradingAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const marketId = String(formData.get("marketId"));
  await runResolutionStep(marketId, "closed", () => closeTradingNow(admin.id, marketId));
}

export async function updateTradingClosesAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const marketId = String(formData.get("marketId"));
  const raw = String(formData.get("tradingClosesAt") ?? "").trim();
  const tradingClosesAt = parseSiteDateTime(raw);
  await runResolutionStep(marketId, "schedule", () => updateTradingClosesAt(admin.id, marketId, tradingClosesAt));
}

export async function cancelAndRefundAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const marketId = String(formData.get("marketId"));
  await runResolutionStep(marketId, "cancelled", () =>
    cancelAndRefundMarket(admin.id, marketId, String(formData.get("rationale") ?? "")),
  );
}

export async function resolveMarketAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const marketId = String(formData.get("marketId"));
  const choice = String(formData.get("outcomeId") ?? "");
  await runResolutionStep(marketId, "resolved", () => {
    if (!choice) throw new ResolutionError("Choose a winning outcome or void the market.");
    return resolveMarket(admin.id, {
      marketId,
      outcomeId: choice === "void" ? null : choice,
      rationale: String(formData.get("rationale") ?? ""),
    });
  });
}

export async function finalizeUndisputedAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const marketId = String(formData.get("marketId"));
  await runResolutionStep(marketId, "resolved", () => finalizeUndisputed(admin.id, marketId));
}

export async function payoutAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const marketId = String(formData.get("marketId"));
  await runResolutionStep(marketId, "paid", () => {
    if (formData.get("confirm") !== "on") throw new ResolutionError("Tick the confirmation box to pay out.");
    return executePayout(admin.id, marketId);
  });
}
