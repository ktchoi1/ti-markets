import "server-only";
import { z } from "zod";
import { database } from "@/lib/db/client";
import { assignCondition, type WeightedCondition } from "./randomization";

const settingsSchema = z.object({
  marketId: z.string().uuid(),
  marketCategory: z.enum(["public", "outcome_controlled", "information_insider"]),
  experimentCondition: z.string().trim().min(1).max(100),
  experimentVersion: z.string().trim().min(1).max(50),
  tradingRule: z.enum(["unrestricted", "subject_allowed_outcomes", "position_cap"]),
  disclosurePolicy: z.enum(["named", "anonymous", "hidden"]),
  experimentWeek: z.string().trim().max(50).optional(),
  cohort: z.string().trim().max(50).optional(),
  assignmentMethod: z.enum(["manual", "randomized"]).default("manual"),
  allowedOutcomeIds: z.array(z.string().uuid()).default([]),
  maxPayoutExposure: z.number().finite().positive().optional(),
  controllerUserIds: z.array(z.string().uuid()).default([]),
  informationInsiderUserIds: z.array(z.string().uuid()).default([]),
  emergencyChange: z.boolean().default(false),
  changeReason: z.string().trim().max(500).optional(),
});

export type ResearchSettingsInput = z.input<typeof settingsSchema>;

export async function updateResearchSettings(adminId: string, raw: ResearchSettingsInput): Promise<number> {
  const input = settingsSchema.parse(raw);
  if (input.emergencyChange && !input.changeReason) throw new Error("Emergency changes require a reason.");
  if (input.tradingRule === "subject_allowed_outcomes" && input.allowedOutcomeIds.length === 0) {
    throw new Error("Select at least one outcome subjects may buy.");
  }
  if (input.tradingRule === "position_cap" && !input.maxPayoutExposure) {
    throw new Error("A payout-exposure cap is required.");
  }
  const sql = database();
  return sql.begin(async (tx) => {
    const [admin] = await tx<{ isAdmin: boolean }[]>`select is_admin as "isAdmin" from users where id = ${adminId}`;
    if (!admin?.isAdmin) throw new Error("Administrator access required.");
    const [market] = await tx<{ currentVersion: number; firstTradedAt: Date | null }[]>`
      select current_condition_version as "currentVersion", first_traded_at as "firstTradedAt"
      from markets where id = ${input.marketId} for update
    `;
    if (!market) throw new Error("Market not found.");
    if (market.firstTradedAt && !input.emergencyChange) throw new Error("Conditions are frozen after the first trade.");
    const outcomes = await tx<{ id: string }[]>`select id from market_outcomes where market_id = ${input.marketId}`;
    const outcomeIds = new Set(outcomes.map(({ id }) => id));
    if (input.allowedOutcomeIds.some((id) => !outcomeIds.has(id))) throw new Error("A permitted outcome is not in this market.");
    const nextVersion = market.currentVersion + 1;
    const restrictionConfig = input.tradingRule === "subject_allowed_outcomes"
      ? { allowedOutcomeIds: input.allowedOutcomeIds }
      : input.tradingRule === "position_cap" ? { maxPayoutExposure: input.maxPayoutExposure } : {};
    await tx`
      insert into market_condition_versions (
        market_id, version, market_category, experiment_condition, experiment_version,
        trading_rule, disclosure_policy, experiment_week, cohort, assignment_method,
        restriction_config, created_by, change_reason, emergency_change
      ) values (
        ${input.marketId}, ${nextVersion}, ${input.marketCategory}, ${input.experimentCondition},
        ${input.experimentVersion}, ${input.tradingRule}, ${input.disclosurePolicy},
        ${input.experimentWeek || null}, ${input.cohort || null}, ${input.assignmentMethod},
        ${tx.json(restrictionConfig)}, ${adminId}, ${input.changeReason || null}, ${input.emergencyChange}
      )
    `;
    for (const userId of new Set(input.controllerUserIds)) {
      await tx`
        insert into market_role_assignments (market_id, condition_version, user_id, role, assigned_by)
        values (${input.marketId}, ${nextVersion}, ${userId}, 'outcome_controller', ${adminId})
      `;
    }
    for (const userId of new Set(input.informationInsiderUserIds)) {
      await tx`
        insert into market_role_assignments (market_id, condition_version, user_id, role, assigned_by)
        values (${input.marketId}, ${nextVersion}, ${userId}, 'information_insider', ${adminId})
      `;
    }
    await tx`update markets set current_condition_version = ${nextVersion} where id = ${input.marketId}`;
    await tx`
      insert into research_events (event_type, actor_user_id, market_id, condition_version, payload)
      values (
        'experiment.condition_assigned', ${adminId}, ${input.marketId}, ${nextVersion},
        ${tx.json({
          previousVersion: market.currentVersion, assignmentMethod: input.assignmentMethod,
          marketCategory: input.marketCategory, experimentCondition: input.experimentCondition,
          experimentVersion: input.experimentVersion, tradingRule: input.tradingRule,
          disclosurePolicy: input.disclosurePolicy, restrictionConfig,
          controllerUserIds: input.controllerUserIds,
          informationInsiderUserIds: input.informationInsiderUserIds,
          emergencyChange: input.emergencyChange, changeReason: input.changeReason,
        })}
      )
    `;
    return nextVersion;
  });
}

const randomizedSettingSchema = z.object({
  name: z.string().min(1), weight: z.number().positive(),
  settings: settingsSchema.omit({ marketId: true, assignmentMethod: true, emergencyChange: true, changeReason: true }),
});

/** Replays from the stored seed, draw index, input hash, and definition version. */
export async function assignRandomizedCondition(adminId: string, marketId: string, batchId: string): Promise<number> {
  const sql = database();
  return sql.begin(async (tx) => {
    const [admin] = await tx<{ isAdmin: boolean }[]>`select is_admin as "isAdmin" from users where id = ${adminId}`;
    if (!admin?.isAdmin) throw new Error("Administrator access required.");
    const [batch] = await tx<{ seed: string; definitionId: string; weightedConditions: unknown }[]>`
      select b.seed, d.id as "definitionId", d.weighted_conditions as "weightedConditions"
      from assignment_batches b join experiment_definitions d on d.id = b.experiment_definition_id
      where b.id = ${batchId} and d.active = true for update of b
    `;
    if (!batch) throw new Error("Active assignment batch not found.");
    const conditions = z.array(randomizedSettingSchema).parse(batch.weightedConditions);
    const [{ nextIndex }] = await tx<{ nextIndex: number }[]>`
      select coalesce(max(draw_index) + 1, 0)::int as "nextIndex" from experimental_assignments where batch_id = ${batchId}
    `;
    const draw = assignCondition(batch.seed, marketId, nextIndex, conditions as WeightedCondition[]);
    const selected = conditions.find(({ name }) => name === draw.selectedCondition)!;
    const [market] = await tx<{ version: number; firstTradedAt: Date | null }[]>`
      select current_condition_version as version, first_traded_at as "firstTradedAt"
      from markets where id = ${marketId} for update
    `;
    if (!market || market.firstTradedAt) throw new Error("Random assignment must occur before the first trade.");
    const nextVersion = market.version + 1;
    const setting = selected.settings;
    const restrictionConfig = setting.tradingRule === "subject_allowed_outcomes"
      ? { allowedOutcomeIds: setting.allowedOutcomeIds }
      : setting.tradingRule === "position_cap" ? { maxPayoutExposure: setting.maxPayoutExposure } : {};
    await tx`
      insert into market_condition_versions (
        market_id, version, market_category, experiment_condition, experiment_version, trading_rule,
        disclosure_policy, experiment_week, cohort, assignment_method, restriction_config, created_by
      ) values (
        ${marketId}, ${nextVersion}, ${setting.marketCategory}, ${setting.experimentCondition},
        ${setting.experimentVersion}, ${setting.tradingRule}, ${setting.disclosurePolicy},
        ${setting.experimentWeek || null}, ${setting.cohort || null}, 'randomized', ${tx.json(restrictionConfig)}, ${adminId}
      )
    `;
    for (const [role, ids] of [["outcome_controller", setting.controllerUserIds], ["information_insider", setting.informationInsiderUserIds]] as const) {
      for (const userId of new Set(ids)) await tx`
        insert into market_role_assignments (market_id, condition_version, user_id, role, assigned_by)
        values (${marketId}, ${nextVersion}, ${userId}, ${role}, ${adminId})
      `;
    }
    await tx`update markets set current_condition_version = ${nextVersion} where id = ${marketId}`;
    await tx`
      insert into experimental_assignments (
        market_id, condition_version, batch_id, draw_index, input_hash, selected_condition, assigned_by
      ) values (${marketId}, ${nextVersion}, ${batchId}, ${nextIndex}, ${draw.inputHash}, ${draw.selectedCondition}, ${adminId})
    `;
    await tx`
      insert into research_events (event_type, actor_user_id, market_id, condition_version, payload)
      values ('experiment.condition_randomized', ${adminId}, ${marketId}, ${nextVersion}, ${tx.json({
        batchId, definitionId: batch.definitionId, drawIndex: nextIndex,
        inputHash: draw.inputHash, algorithmVersion: draw.algorithmVersion,
        selectedCondition: draw.selectedCondition,
      })})
    `;
    return nextVersion;
  });
}
