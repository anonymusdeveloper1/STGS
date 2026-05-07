import { SettlementType } from "@prisma/client";

export function calculateSettlement(advanceAmount: number, verifiedExpenseAmount: number) {
  if (verifiedExpenseAmount > advanceAmount) {
    return {
      type: SettlementType.REIMBURSEMENT,
      amount: verifiedExpenseAmount - advanceAmount,
    };
  }

  if (advanceAmount > verifiedExpenseAmount) {
    return {
      type: SettlementType.REPAYMENT,
      amount: advanceAmount - verifiedExpenseAmount,
    };
  }

  return {
    type: SettlementType.NONE,
    amount: 0,
  };
}
