import { describe, expect, it } from "vitest";
import { settleLmsrCost } from "@/lib/trading/money";

describe("trade cash settlement", () => {
  it("rounds buy charges upward", () => {
    expect(settleLmsrCost(1.0000001)).toEqual({ chargedCost: 1.000001, walletDelta: -1.000001 });
  });

  it("rounds sale proceeds downward", () => {
    expect(settleLmsrCost(-1.0000009)).toEqual({ chargedCost: -1, walletDelta: 1 });
  });
});
