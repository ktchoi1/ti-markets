"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireConsentedUser } from "@/lib/auth/guards";
import type { UploadTarget } from "@/lib/evidence/storage";
import { disputeProposal, proposeResolution, startEvidenceUpload } from "@/lib/resolution/proposals";
import { ResolutionError } from "@/lib/resolution/service";

export type ProposalStepResult<T = null> = { ok: true; value: T } | { ok: false; message: string };

async function asResult<T>(step: () => Promise<T>): Promise<ProposalStepResult<T>> {
  try {
    return { ok: true, value: await step() };
  } catch (error) {
    if (error instanceof ResolutionError) return { ok: false, message: error.message };
    throw error;
  }
}

export async function startEvidenceUploadAction(input: {
  marketId: string; contentType: string; byteSize: number;
}): Promise<ProposalStepResult<UploadTarget>> {
  const user = await requireConsentedUser();
  return asResult(() => startEvidenceUpload(user.id, input));
}

export async function proposeResolutionAction(input: {
  marketId: string; outcomeId: string; statement: string; evidencePath: string | null; captureMethod: "camera" | "file_upload";
}): Promise<ProposalStepResult<string>> {
  const user = await requireConsentedUser();
  const result = await asResult(() => proposeResolution(user.id, input));
  if (result.ok) revalidatePath(`/markets/${input.marketId}`);
  return result;
}

export async function disputeAction(formData: FormData): Promise<void> {
  const user = await requireConsentedUser();
  const marketId = String(formData.get("marketId"));
  const result = await asResult(() => disputeProposal(user.id, {
    proposalId: String(formData.get("proposalId")),
    reason: String(formData.get("reason") ?? ""),
  }));
  redirect(result.ok
    ? `/markets/${marketId}?notice=disputed`
    : `/markets/${marketId}?resolutionError=${encodeURIComponent(result.message)}`);
}
