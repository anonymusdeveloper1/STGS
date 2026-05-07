import { describe, expect, it } from "vitest";
import { SettlementType } from "@prisma/client";
import { calculateSettlement } from "../services/settlement.js";

describe("calculateSettlement", () => {
  it("returns reimbursement when verified expenses exceed the advance", () => {
    expect(calculateSettlement(10000, 14500)).toEqual({
      type: SettlementType.REIMBURSEMENT,
      amount: 4500,
    });
  });

  it("returns repayment when the advance exceeds verified expenses", () => {
    expect(calculateSettlement(10000, 7500)).toEqual({
      type: SettlementType.REPAYMENT,
      amount: 2500,
    });
  });

  it("returns no settlement when values are equal", () => {
    expect(calculateSettlement(10000, 10000)).toEqual({
      type: SettlementType.NONE,
      amount: 0,
    });
  });
});
