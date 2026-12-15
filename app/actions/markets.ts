"use server";

import { redirect } from "next/navigation";
import { requireConsentedUser } from "@/lib/auth/guards";
import { createMarket } from "@/lib/markets/service";
import { parseSiteDateTime } from "@/lib/time";

function optionalSiteDate(value: FormDataEntryValue | null): Date | undefined {
  const raw = String(value ?? "").trim();
  if (!raw) return undefined;
  const date = parseSiteDateTime(raw);
  if (Number.isNaN(date.getTime())) throw new Error("Enter a valid event time.");
  return date;
}

function isRedirect(error: unknown): boolean {
  return typeof error === "object" && error !== null && "digest" in error
    && String((error as { digest?: unknown }).digest).startsWith("NEXT_REDIRECT");
}

export async function createMarketAction(formData: FormData): Promise<void> {
  const user = await requireConsentedUser();
  try {
    const closes = parseSiteDateTime(String(formData.get("tradingClosesAt") ?? ""));
    if (Number.isNaN(closes.getTime())) throw new Error("Enter a valid trading close time.");
    const outcomes = String(formData.get("outcomes") ?? "")
      .split("\n").map((item) => item.trim()).filter(Boolean);
    const marketId = await createMarket(user.id, {
      question: String(formData.get("question") ?? ""),
      description: String(formData.get("description") ?? ""),
      resolutionCriteria: String(formData.get("resolutionCriteria") ?? ""),
      tradingClosesAt: closes,
      eventStartsAt: optionalSiteDate(formData.get("eventStartsAt")),
      eventEndsAt: optionalSiteDate(formData.get("eventEndsAt")),
      liquidityParameter: Number(formData.get("liquidityParameter") ?? 100),
      outcomes,
    });
    redirect(`/markets/${marketId}`);
  } catch (error) {
    if (isRedirect(error)) throw error;
    const message = error instanceof Error && error.name !== "ZodError"
      ? error.message
      : "Check the question, outcomes, and close time, then try again.";
    redirect(`/markets/new?error=${encodeURIComponent(message)}`);
  }
}
