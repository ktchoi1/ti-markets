import { createHash } from "node:crypto";

export const RANDOMIZATION_ALGORITHM = "sha256-counter-v1";

export type WeightedCondition = { name: string; weight: number };

export type RandomizedAssignment = {
  selectedCondition: string;
  inputHash: string;
  unitDraw: number;
  algorithmVersion: typeof RANDOMIZATION_ALGORITHM;
};

/** Deterministic assignment: identical inputs always produce the same draw. */
export function assignCondition(
  seed: string,
  marketId: string,
  drawIndex: number,
  conditions: readonly WeightedCondition[],
): RandomizedAssignment {
  if (!seed || !marketId || !Number.isSafeInteger(drawIndex) || drawIndex < 0) {
    throw new Error("Randomization requires a seed, market ID, and nonnegative draw index.");
  }
  if (conditions.length === 0 || conditions.some((item) => !item.name || !Number.isFinite(item.weight) || item.weight <= 0)) {
    throw new Error("Every randomization condition needs a name and positive finite weight.");
  }

  const canonicalConditions = conditions.map(({ name, weight }) => ({ name, weight }));
  const input = JSON.stringify({
    algorithm: RANDOMIZATION_ALGORITHM,
    seed,
    marketId,
    drawIndex,
    conditions: canonicalConditions,
  });
  const inputHash = createHash("sha256").update(input).digest("hex");
  // 13 hex digits = 52 random bits, exactly representable as a JavaScript integer.
  const unitDraw = Number.parseInt(inputHash.slice(0, 13), 16) / 0x10000000000000;
  const totalWeight = conditions.reduce((sum, item) => sum + item.weight, 0);
  const threshold = unitDraw * totalWeight;
  let cumulative = 0;
  let selectedCondition = conditions.at(-1)!.name;
  for (const condition of conditions) {
    cumulative += condition.weight;
    if (threshold < cumulative) {
      selectedCondition = condition.name;
      break;
    }
  }

  return { selectedCondition, inputHash, unitDraw, algorithmVersion: RANDOMIZATION_ALGORITHM };
}
