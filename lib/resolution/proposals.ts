import "server-only";
import { randomUUID } from "node:crypto";
import type { TransactionSql } from "postgres";
import { z } from "zod";
import { database } from "@/lib/db/client";
import { evidenceFlags, readMetadata, sha256, type EvidenceMetadata } from "@/lib/evidence/inspect";
import {
  createUploadTarget, EVIDENCE_TYPES, isEvidencePath, MAX_EVIDENCE_BYTES, readEvidenceObject, type UploadTarget,
} from "@/lib/evidence/storage";
import { ResolutionError, resolveMarket } from "./service";

export function disputeWindowMinutes(): number {
  const configured = Number(process.env.DISPUTE_WINDOW_MINUTES ?? 24 * 60);
  return Number.isFinite(configured) && configured > 0 ? configured : 24 * 60;
}

const uploadSchema = z.object({
  marketId: z.string().uuid(),
  contentType: z.string(),
  byteSize: z.number().int().positive(),
});

const proposalSchema = z.object({
  marketId: z.string().uuid(),
  outcomeId: z.string().uuid(),
  statement: z.string().trim().min(5).max(2_000),
  evidencePath: z.string().nullable(),
  captureMethod: z.enum(["camera", "file_upload"]),
});

const disputeSchema = z.object({
  proposalId: z.string().uuid(),
  reason: z.string().trim().min(5).max(2_000),
});

type ClosedMarket = { id: string; status: string; createdAt: Date; databaseNow: Date; conditionVersion: number };

async function lockClosedMarket(tx: TransactionSql, marketId: string): Promise<ClosedMarket> {
  const [market] = await tx<(ClosedMarket & { tradingClosesAt: Date })[]>`
    select id, status, created_at as "createdAt", trading_closes_at as "tradingClosesAt", now() as "databaseNow",
      current_condition_version as "conditionVersion"
    from markets where id = ${marketId} for update
  `;
  if (!market) throw new ResolutionError("Market not found.");
  if (market.databaseNow < market.tradingClosesAt) {
    throw new ResolutionError("Resolutions can be proposed once trading has closed.");
  }
  return market;
}

/** Any trader in the market may propose or dispute; admins may always propose. */
async function canParticipate(tx: TransactionSql, userId: string, marketId: string): Promise<boolean> {
  const [row] = await tx<{ allowed: boolean }[]>`
    select (
      exists (select 1 from trades where market_id = ${marketId} and user_id = ${userId})
      or exists (select 1 from users where id = ${userId} and is_admin)
    ) as allowed
  `;
  return row.allowed;
}

/** Signed upload target for a proposal photo. proposeResolution writes the proposal row. */
export async function startEvidenceUpload(userId: string, raw: z.input<typeof uploadSchema>): Promise<UploadTarget> {
  const parsed = uploadSchema.safeParse(raw);
  if (!parsed.success) throw new ResolutionError("Choose a photo to upload.");
  const input = parsed.data;
  const extension = EVIDENCE_TYPES[input.contentType];
  if (!extension) throw new ResolutionError("Evidence must be a JPEG, PNG, WebP or HEIC photo.");
  if (input.byteSize > MAX_EVIDENCE_BYTES) throw new ResolutionError("Photos must be under 15 MB.");
  const sql = database();
  await sql.begin(async (tx) => {
    const market = await lockClosedMarket(tx, input.marketId);
    if (market.status !== "open" && market.status !== "closed") {
      throw new ResolutionError("A resolution has already been proposed for this market.");
    }
    if (!(await canParticipate(tx, userId, input.marketId))) {
      throw new ResolutionError("Only traders in this market can propose a resolution.");
    }
  });
  return createUploadTarget(`${input.marketId}/${randomUUID()}.${extension}`);
}

/** Records the proposal, inspects any uploaded photo, and opens the dispute window. */
export async function proposeResolution(userId: string, raw: z.input<typeof proposalSchema>): Promise<string> {
  const parsed = proposalSchema.safeParse(raw);
  if (!parsed.success) throw new ResolutionError("Choose an outcome and explain your call in at least 5 characters.");
  const input = parsed.data;

  let evidence: { body: Buffer; hash: string; metadata: EvidenceMetadata } | null = null;
  if (input.evidencePath) {
    if (!isEvidencePath(input.evidencePath) || !input.evidencePath.startsWith(`${input.marketId}/`)) {
      throw new ResolutionError("That photo does not belong to this market.");
    }
    const body = await readEvidenceObject(input.evidencePath);
    if (!body) throw new ResolutionError("The photo upload did not finish. Please try again.");
    if (body.length > MAX_EVIDENCE_BYTES) throw new ResolutionError("Photos must be under 15 MB.");
    evidence = { body, hash: sha256(body), metadata: await readMetadata(body) };
  }

  const sql = database();
  return sql.begin(async (tx) => {
    const market = await lockClosedMarket(tx, input.marketId);
    if (market.status !== "open" && market.status !== "closed") {
      throw new ResolutionError("A resolution has already been proposed for this market.");
    }
    if (!(await canParticipate(tx, userId, input.marketId))) {
      throw new ResolutionError("Only traders in this market can propose a resolution.");
    }
    const [outcome] = await tx<{ id: string }[]>`
      select id from market_outcomes where id = ${input.outcomeId} and market_id = ${input.marketId}
    `;
    if (!outcome) throw new ResolutionError("That outcome does not belong to this market.");

    let evidenceFileId: string | null = null;
    let flagCount = 0;
    if (evidence) {
      const [duplicate] = await tx<{ id: string }[]>`
        select id from evidence_files where sha256 = ${evidence.hash} order by uploaded_at limit 1
      `;
      const [file] = await tx<{ id: string }[]>`
        insert into evidence_files (market_id, submitted_by, storage_path, sha256, exif_metadata, capture_method)
        values (
          ${input.marketId}, ${userId}, ${input.evidencePath}, ${evidence.hash},
          ${tx.json(evidence.metadata)}, ${input.captureMethod}
        )
        returning id
      `;
      evidenceFileId = file.id;
      const flags = evidenceFlags(evidence.metadata, {
        marketCreatedAt: market.createdAt, now: market.databaseNow, duplicateOf: duplicate?.id ?? null,
      });
      for (const flag of flags) {
        await tx`
          insert into evidence_flags (evidence_file_id, flag_type, details)
          values (${file.id}, ${flag.flagType}, ${tx.json(flag.details)})
        `;
      }
      flagCount = flags.length;
    }

    const [proposal] = await tx<{ id: string; disputeClosesAt: Date }[]>`
      insert into resolution_proposals (
        market_id, proposed_outcome_id, proposed_by, evidence_file_id, requires_admin_review, dispute_closes_at, statement
      ) values (
        ${input.marketId}, ${input.outcomeId}, ${userId}, ${evidenceFileId}, ${!evidenceFileId || flagCount > 0},
        now() + make_interval(secs => ${disputeWindowMinutes() * 60}), ${input.statement}
      )
      returning id, dispute_closes_at as "disputeClosesAt"
    `;
    await tx`update markets set status = 'pending_resolution' where id = ${input.marketId}`;
    await tx`
      insert into research_events (event_type, actor_user_id, market_id, condition_version, payload)
      values (
        'resolution.proposed', ${userId}, ${input.marketId}, ${market.conditionVersion},
        ${tx.json({
          proposalId: proposal.id, outcomeId: input.outcomeId, evidenceFileId, flagCount,
          disputeClosesAt: proposal.disputeClosesAt,
        })}
      )
    `;
    return proposal.id;
  });
}

export async function disputeProposal(userId: string, raw: z.input<typeof disputeSchema>): Promise<string> {
  const parsed = disputeSchema.safeParse(raw);
  if (!parsed.success) throw new ResolutionError("Explain your dispute in at least 5 characters.");
  const input = parsed.data;
  const sql = database();
  return sql.begin(async (tx) => {
    const [proposal] = await tx<{ marketId: string; proposedBy: string }[]>`
      select market_id as "marketId", proposed_by as "proposedBy" from resolution_proposals where id = ${input.proposalId}
    `;
    if (!proposal) throw new ResolutionError("Proposal not found.");
    const [market] = await tx<{ status: string; conditionVersion: number; windowOpen: boolean }[]>`
      select m.status, m.current_condition_version as "conditionVersion", now() < p.dispute_closes_at as "windowOpen"
      from markets m join resolution_proposals p on p.market_id = m.id
      where p.id = ${input.proposalId}
      for update of m
    `;
    if (market.status !== "pending_resolution" && market.status !== "disputed") {
      throw new ResolutionError("This market has already been decided.");
    }
    if (!market.windowOpen) throw new ResolutionError("The dispute window for this proposal has closed.");
    if (proposal.proposedBy === userId) throw new ResolutionError("You cannot dispute your own proposal.");
    // Admins decide disputes, so only traders can raise them.
    const [trader] = await tx<{ traded: boolean }[]>`
      select exists (select 1 from trades where market_id = ${proposal.marketId} and user_id = ${userId}) as traded
    `;
    if (!trader.traded) throw new ResolutionError("Only traders in this market can dispute a proposal.");
    const [existing] = await tx<{ id: string }[]>`
      select id from disputes where proposal_id = ${input.proposalId} and submitted_by = ${userId}
    `;
    if (existing) throw new ResolutionError("You have already disputed this proposal.");
    const [dispute] = await tx<{ id: string }[]>`
      insert into disputes (proposal_id, submitted_by, reason) values (${input.proposalId}, ${userId}, ${input.reason})
      returning id
    `;
    await tx`update markets set status = 'disputed' where id = ${proposal.marketId}`;
    await tx`
      insert into research_events (event_type, actor_user_id, market_id, condition_version, payload)
      values (
        'resolution.disputed', ${userId}, ${proposal.marketId}, ${market.conditionVersion},
        ${tx.json({ proposalId: input.proposalId, disputeId: dispute.id })}
      )
    `;
    return dispute.id;
  });
}

/** Admin one-click finalization of a proposal whose dispute window closed with no disputes. */
export async function finalizeUndisputed(adminId: string, marketId: string): Promise<string> {
  const sql = database();
  const [proposal] = await sql<{
    outcomeId: string; statement: string; proposerName: string; windowOpen: boolean; disputes: number; status: string;
  }[]>`
    select p.proposed_outcome_id as "outcomeId", p.statement, u.display_name as "proposerName",
      now() < p.dispute_closes_at as "windowOpen", m.status,
      (select count(*)::int from disputes d where d.proposal_id = p.id) as disputes
    from resolution_proposals p
    join users u on u.id = p.proposed_by
    join markets m on m.id = p.market_id
    where p.market_id = ${marketId}
  `;
  if (!proposal) throw new ResolutionError("There is no proposal to finalize.");
  if (proposal.windowOpen) throw new ResolutionError("The dispute window is still open.");
  if (proposal.disputes > 0 || proposal.status !== "pending_resolution") {
    throw new ResolutionError("Only an undisputed, undecided proposal can be finalized in one click.");
  }
  return resolveMarket(adminId, {
    marketId,
    outcomeId: proposal.outcomeId,
    rationale: `Undisputed proposal by ${proposal.proposerName}: ${proposal.statement}`,
  });
}

export type ProposalView = {
  id: string;
  outcomeId: string;
  outcomeLabel: string;
  proposedBy: string;
  proposerName: string;
  statement: string;
  proposedAt: Date;
  disputeClosesAt: Date;
  windowOpen: boolean;
  requiresAdminReview: boolean;
  evidence: {
    id: string;
    captureMethod: string;
    metadata: EvidenceMetadata;
    flags: string[];
    /** HEIC photos open as a link; most browsers cannot show them inline. */
    previewable: boolean;
  } | null;
  disputes: { id: string; submittedBy: string; submitterName: string; reason: string; submittedAt: Date }[];
};

export async function getProposal(marketId: string): Promise<ProposalView | null> {
  const sql = database();
  const [proposal] = await sql<(Omit<ProposalView, "evidence" | "disputes"> & {
    evidenceId: string | null; captureMethod: string | null; metadata: EvidenceMetadata | null; storagePath: string | null;
  })[]>`
    select p.id, p.proposed_outcome_id as "outcomeId", o.label as "outcomeLabel", p.proposed_by as "proposedBy",
      u.display_name as "proposerName", p.statement, p.proposed_at as "proposedAt",
      p.dispute_closes_at as "disputeClosesAt", now() < p.dispute_closes_at as "windowOpen",
      p.requires_admin_review as "requiresAdminReview",
      e.id as "evidenceId", e.capture_method as "captureMethod", e.exif_metadata as metadata,
      e.storage_path as "storagePath"
    from resolution_proposals p
    join market_outcomes o on o.id = p.proposed_outcome_id
    join users u on u.id = p.proposed_by
    left join evidence_files e on e.id = p.evidence_file_id
    where p.market_id = ${marketId}
  `;
  if (!proposal) return null;
  const [flags, disputes] = await Promise.all([
    proposal.evidenceId
      ? sql<{ flagType: string }[]>`
          select flag_type as "flagType" from evidence_flags where evidence_file_id = ${proposal.evidenceId} order by created_at
        `
      : Promise.resolve([]),
    sql<ProposalView["disputes"]>`
      select d.id, d.submitted_by as "submittedBy", u.display_name as "submitterName", d.reason,
        d.submitted_at as "submittedAt"
      from disputes d join users u on u.id = d.submitted_by
      where d.proposal_id = ${proposal.id}
      order by d.submitted_at
    `,
  ]);
  const { evidenceId, captureMethod, metadata, storagePath, ...rest } = proposal;
  return {
    ...rest,
    evidence: evidenceId ? {
      id: evidenceId,
      captureMethod: captureMethod ?? "file_upload",
      metadata: metadata ?? { capturedAt: null, cameraMake: null, cameraModel: null, hasLocation: false },
      flags: flags.map((flag) => flag.flagType),
      previewable: !/\.hei[cf]$/.test(storagePath ?? ""),
    } : null,
    disputes,
  };
}

/** What this user may do right now. Mirrors the checks in proposeResolution and disputeProposal. */
export async function resolutionPermissions(userId: string, marketId: string): Promise<{ canPropose: boolean; canDispute: boolean }> {
  const sql = database();
  const [row] = await sql<{ canPropose: boolean; canDispute: boolean }[]>`
    with participant as (
      select (
        exists (select 1 from trades t where t.market_id = ${marketId} and t.user_id = ${userId})
        or exists (select 1 from users u where u.id = ${userId} and u.is_admin)
      ) as allowed
    )
    select
      (m.status in ('open', 'closed') and now() >= m.trading_closes_at and participant.allowed) as "canPropose",
      coalesce((
        m.status in ('pending_resolution', 'disputed') and now() < p.dispute_closes_at
        and p.proposed_by <> ${userId}
        and exists (select 1 from trades t where t.market_id = m.id and t.user_id = ${userId})
        and not exists (select 1 from disputes d where d.proposal_id = p.id and d.submitted_by = ${userId})
      ), false) as "canDispute"
    from markets m
    cross join participant
    left join resolution_proposals p on p.market_id = m.id
    where m.id = ${marketId}
  `;
  return row ?? { canPropose: false, canDispute: false };
}
