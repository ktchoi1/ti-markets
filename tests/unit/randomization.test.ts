import { describe, expect, it } from "vitest";
import { assignCondition } from "@/lib/research/randomization";

describe("experimental randomization", () => {
  const conditions = [
    { name: "unrestricted", weight: 1 },
    { name: "yes-only", weight: 1 },
    { name: "capped", weight: 2 },
  ];

  it("reproduces an assignment from its logged inputs", () => {
    const first = assignCondition("study-seed", "market-17", 4, conditions);
    const replay = assignCondition("study-seed", "market-17", 4, conditions);
    expect(replay).toEqual(first);
  });

  it("changes the audit hash when an assignment input changes", () => {
    const first = assignCondition("study-seed", "market-17", 4, conditions);
    const second = assignCondition("study-seed", "market-17", 5, conditions);
    expect(second.inputHash).not.toBe(first.inputHash);
  });

  it("only selects configured conditions", () => {
    for (let index = 0; index < 100; index += 1) {
      expect(conditions.map((item) => item.name)).toContain(
        assignCondition("study-seed", `market-${index}`, index, conditions).selectedCondition,
      );
    }
  });
});
