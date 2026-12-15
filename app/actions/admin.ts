"use server";

import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/guards";
import { updateResearchSettings } from "@/lib/research/admin";

export async function updateResearchSettingsAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const marketId = String(formData.get("marketId"));
  await updateResearchSettings(admin.id, {
    marketId,
    marketCategory: String(formData.get("marketCategory")) as "public" | "outcome_controlled" | "information_insider",
    experimentCondition: String(formData.get("experimentCondition") || "baseline"),
    experimentVersion: String(formData.get("experimentVersion") || "v1"),
    tradingRule: String(formData.get("tradingRule")) as "unrestricted" | "subject_allowed_outcomes" | "position_cap",
    disclosurePolicy: String(formData.get("disclosurePolicy")) as "named" | "anonymous" | "hidden",
    experimentWeek: String(formData.get("experimentWeek") || ""),
    cohort: String(formData.get("cohort") || ""),
    assignmentMethod: "manual",
    allowedOutcomeIds: formData.getAll("allowedOutcomeIds").map(String),
    maxPayoutExposure: formData.get("maxPayoutExposure") ? Number(formData.get("maxPayoutExposure")) : undefined,
    controllerUserIds: formData.getAll("controllerUserIds").map(String),
    informationInsiderUserIds: formData.getAll("informationInsiderUserIds").map(String),
    emergencyChange: formData.get("emergencyChange") === "on",
    changeReason: String(formData.get("changeReason") || ""),
  });
  redirect(`/admin/markets/${marketId}?saved=1`);
}
